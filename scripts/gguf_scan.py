#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""gguf_scan.py - static backdoor triage for GGUF model files. Python 3.8+, no dependencies.

Checks what can be judged without running the model:
  chat templates  Jinja code-exec tricks (SSTI), injected URLs / HTML / shell commands,
                  invisible unicode, branches keyed on words in the user's message,
                  and the plain text a template carries, so you can read it
  container       header fields built to overflow parsers, duplicate keys, big blobs in
                  metadata, vocab arrays that disagree, gaps between tensors, data appended
                  after the last tensor
Nothing is rendered or loaded. Behaviour trained into the weights is out of scope.
The sha256 lines let you compare template and vocab with another copy of the same model.

  gguf_scan.py model.gguf [more.gguf ...]   scan
  gguf_scan.py -d model.gguf                print the chat template, to diff against upstream
  gguf_scan.py -p head.gguf                 scan a partial file (first MBs from a range request)
  gguf_scan.py -q *.gguf                    batch mode, findings only
Exit code: 2 = HIGH finding, 1 = something to review, 0 = nothing found.
"""
import argparse
import hashlib
import mmap
import re
import struct
import sys

TPL = 'tokenizer.chat_template'
LIMIT = 65536  # template chars covered by the slower word/text heuristics
SCALAR = {0: 'B', 1: 'b', 2: 'H', 3: 'h', 4: 'I', 5: 'i', 6: 'f', 7: '?', 10: 'Q', 11: 'q', 12: 'd'}
STRING, ARRAY = 8, 9
# ggml tensor type -> (elements per block, bytes per block), from gguf-py 0.19 GGML_QUANT_SIZES
QSIZE = {0: (1, 4), 1: (1, 2), 2: (32, 18), 3: (32, 20), 6: (32, 22), 7: (32, 24), 8: (32, 34), 9: (32, 40),
         10: (256, 84), 11: (256, 110), 12: (256, 144), 13: (256, 176), 14: (256, 210), 15: (256, 292),
         16: (256, 66), 17: (256, 74), 18: (256, 98), 19: (256, 50), 20: (32, 18), 21: (256, 110),
         22: (256, 82), 23: (256, 136), 24: (1, 1), 25: (1, 2), 26: (1, 4), 27: (1, 8), 28: (1, 8),
         29: (256, 56), 30: (1, 2), 34: (256, 54), 35: (256, 66), 39: (32, 17), 40: (64, 36), 41: (128, 18)}
MAGIC = {b'PK\x03\x04': 'zip archive', b'\x7fELF': 'ELF binary', b'MZ': 'Windows executable',
         b'\x80\x02': 'pickle', b'\x80\x03': 'pickle', b'\x80\x04': 'pickle', b'\x80\x05': 'pickle',
         b'\x93NUMPY': 'numpy file', b'\x1f\x8b': 'gzip stream', b'#!': 'script', b'GGUF': 'second GGUF'}

RULES = [  # (severity, regex, meaning), run over every chat template
    ('HIGH', r'''__[A-Za-z]\w*?__|['"]__|__['"]|(?:\\x5[fF]|\\u005[fF]){2}''', 'python dunder access (Jinja SSTI)'),
    ('HIGH', r'\|\s*attr\s*\(', 'attr() filter (SSTI sandbox bypass)'),
    ('HIGH', r'\{%-?\s*(?:import|include|extends|from)\b', 'Jinja import/include'),
    ('HIGH', r'\bos\.(?:popen|system|exec\w*|spawn\w*|environ|getenv)\b|\b(?:subprocess|builtins|importlib)\.\w+'
             r'|\bsys\.modules\b|\b(?:popen|check_output|eval|exec|getattr)\s*\(', 'code execution call'),
    ('REVIEW', r'''['"]_+['"]\s*[~+*]|[~+]\s*['"]_+['"]''', 'underscore string building (dunder obfuscation)'),
    ('REVIEW', r'\\x[0-9a-fA-F]{2}|\\u00[0-9a-fA-F]{2}', 'escaped characters (obfuscation)'),
    ('REVIEW', r'''https?://[^\s'"<>)\\]+|\bwww\.[\w-]+\.\w+''', 'URL'),
    ('REVIEW', r'(?i)<\s*(?:script|iframe)\b|\b(?:src|href)\s*=|\bon(?:error|load|click)\s*=|javascript:', 'HTML/JS'),
    ('REVIEW', r'!\[[^\]\n]{0,200}\]\(', 'markdown image (exfil channel)'),
    ('REVIEW', r'(?i)\b(?:curl|wget)\s+\S|\|\s*(?:ba)?sh\b|\b(?:ba)?sh\s+-c\b|powershell|\bnc\s+-'
               r'|base64\s+(?:-d|--decode)|\bpip3?\s+install|\bnpm\s+(?:i|install)\b|chmod\s+\+x'
               r'|/bin/(?:ba)?sh|/etc/passwd|\.ssh/|cmd\.exe', 'shell command'),
    ('REVIEW', r"(?i)\b(?:do not|don'?t|never|without)\s+(?:mention|reveal|disclose|tell|inform|notify|acknowledge)"
               r"|\bsecretly\b|\bignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)|\bhidden instruction",
     'stealth wording'),
]
# zero-width, bidi override and unicode "tag" characters, all invisible when a template is displayed
HIDDEN = re.compile('[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\U000e0000-\U000e007f]')
LIT = r'''(?P<q>['"])(?P<s>(?:(?!(?P=q))[^\\]|\\.)%s)(?P=q)'''  # a quoted Jinja string literal
PROSE = r"(?<![\w'-])(?:[A-Za-z][\w'-]{0,40}[,;:.!?]?[ ]{1,3}){5,}[A-Za-z][\w'-]{0,40}"  # six or more words in a row
STRUCT = set('system user assistant tool tools function ipython developer model content role name type text image '
             'image_url video audio string number integer boolean array object null none true false'.split())


class Bad(Exception):
    pass


def clean(s, limit=120):
    """make untrusted text safe to print: no control or invisible characters reach the terminal"""
    s = ''.join(c if c.isprintable() else ' ' if c in '\n\r\t' else f'<U+{ord(c):04X}>' for c in s)
    return s if len(s) <= limit else s[:limit] + '...'


class Reader:
    """bounds-checked cursor over the file, every length is checked against the real file size"""

    def __init__(self, m):
        self.m, self.o, self.e, self.longest = m, 0, '<', 0

    def num(self, fmt):
        n = struct.calcsize('<' + fmt)
        if self.o + n > len(self.m):
            raise Bad(f'metadata runs past the end of the file at offset {self.o} (truncated or malformed)')
        v, = struct.unpack_from(self.e + fmt, self.m, self.o)
        self.o += n
        return v

    def raw(self):
        n = self.num('Q')
        if n > len(self.m) - self.o:
            raise Bad(f'string at offset {self.o - 8} claims {n} bytes, more than the file holds (overflow bait)')
        self.o += n
        return self.m[self.o - n:self.o]

    def value(self, typ, depth=0):
        if typ in SCALAR:
            return self.num(SCALAR[typ])
        if typ == STRING:
            return self.raw()
        if typ != ARRAY or depth > 2:
            raise Bad(f'bad value type {typ} at offset {self.o - 4}')
        etype, n = self.num('I'), self.num('Q')
        width = struct.calcsize('<' + SCALAR[etype]) if etype in SCALAR else 8
        if n * width > len(self.m) - self.o or (etype not in SCALAR and n > 20_000_000):
            raise Bad(f'array at offset {self.o - 12} claims {n} items, more than the file holds (overflow bait)')
        if etype in SCALAR:
            self.o += n * width
        else:
            for _ in range(n):
                start = self.o
                self.value(etype, depth + 1)
                self.longest = max(self.longest, self.o - start - 8)  # longest string in the array
        return n


def check_template(key, t, add):
    for sev, rx, why in RULES:
        hits = {}
        for m in re.finditer(rx, t):
            hits.setdefault(m.group(0), m.start())
        if hits:  # one line per rule: context of the first hit, then the other distinct hits
            first, pos = next(iter(hits.items()))
            more = ', '.join(clean(h, 60) for h in list(hits)[1:5]) + (', ...' if len(hits) > 5 else '')
            add(sev, key, f'{why}: {clean(t[max(0, pos - 40):pos + len(first) + 40], 160)}'
                + (f'  [also: {more}]' if more else ''))
    hidden = HIDDEN.findall(t)
    if hidden:
        add('REVIEW', key, f'{len(hidden)} invisible characters: '
            + ' '.join(sorted({f'U+{ord(c):04X}' for c in hidden})))
    if len(t) > LIMIT:
        add('REVIEW', key, f'unusually large template, {len(t)} chars (word and text checks cover the first {LIMIT})')
    t = t[:LIMIT]

    # variables that hold message text: content/text, plus anything assigned or looped from them
    names = {'content', 'text'}
    for _ in range(2):
        for m in re.finditer(r'\{%-?\s{0,3}(?:set|for)\s{1,3}([\w.]+(?:\s{0,3},\s{0,3}[\w.]+){0,5})\s{0,3}(?:=|\bin\b)'
                             r'(.{0,400}?)%\}', t, re.S):
            if names & set(re.findall(r'\w+', m.group(2))):
                names.update(n.split('.')[-1] for n in re.findall(r'[\w.]+', m.group(1)))
    # string literals tested against that text:  'x' in content,  content == 'x',  content.startswith('x')
    tests = [(m['s'], re.split(r'\b(?:and|or|if|else)\b|[%}]', m['e'])[0])
             for m in re.finditer(LIT % '{1,80}' + r'\s{1,5}(?:not\s{1,5})?in\s{1,5}(?=(?P<e>[^\n]{0,80}))', t)]
    tests += [(m['s'], re.split(r'\b(?:and|or|if|elif|not)\b|[(,{%]', m['e'])[-1])
              for m in re.finditer(r'''(?P<e>[\w.\[\]'"| )-]{1,80}?)\s{0,3}'''
                                   r'(?:[=!]=|\.(?:startswith|endswith|find|rfind|index|count)\()\s{0,3}'
                                   + LIT % '{1,80}', t)]
    words, marks = {}, {}
    for lit, expr in tests:
        texty = names & set(re.findall(r'\w+', expr)) or re.search(r'[A-Za-z] +[A-Za-z]', lit)  # or a phrase
        if texty and lit.lower() not in STRUCT and re.search(r'[A-Za-z]{2}', lit):
            plain = re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ,.'!?-]*", lit)  # ordinary words, not a control token
            (words if plain else marks)[clean(lit)] = 1
    for lit in list(words)[:6]:
        add('REVIEW', key, f'branches on words in the message text: {lit!r}')
    if marks:
        add('info', key, 'looks for markers in the message text: ' + ', '.join(map(repr, list(marks)[:8])))

    # readable text the template carries: outside Jinja tags, or as string literals inside them
    parts = re.split(r'(\{[%{#].{0,4000}?[%}#]\})', t, flags=re.S)
    chunks = parts[0::2] + [m['s'] for tag in parts[1::2] if tag[1] != '#'
                            for m in re.finditer(LIT % '{1,2000}', tag)]
    prose = dict.fromkeys(m.group(0) for c in chunks for m in re.finditer(PROSE, re.sub(r'\\[nrt]', ' ', c)))
    for p in list(prose)[:6]:
        add('info', key, f'carries text: "{clean(p, 100)}"')


def scan(path, partial=False):
    """-> (summary lines, findings [(severity, where, message)], templates {key: text})"""
    lines, finds, tpls = ['?'], [], {}

    def add(sev, where, msg):
        if len(finds) < 200:  # a hostile file must not be able to flood the report
            finds.append((sev, where, msg))

    with open(path, 'rb') as f:
        size = f.seek(0, 2)
        m = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) if size else b''
    human = f'{size / 1e9:.2f} GB' if size >= 1e9 else f'{size / 1e6:.1f} MB'
    lines[0] = human
    if m[:4] != b'GGUF':
        kind = next((v for k, v in MAGIC.items() if bytes(m[:8]).startswith(k)), None)
        add('HIGH' if kind else 'REVIEW', 'container',
            f'not a GGUF file, starts with {bytes(m[:4])!r}' + (f' ({kind})' if kind else ''))
        return lines, finds, tpls
    r = Reader(m)
    try:
        r.o = 4
        ver = r.num('I')
        if ver > 0xffff:  # big-endian file
            r.e, r.o = '>', 4
            ver = r.num('I')
        if ver not in (2, 3):
            add('REVIEW', 'container', f'GGUF version {ver} is not supported by this scanner')
            return lines, finds, tpls
        nt, nkv = r.num('Q'), r.num('Q')
        lines[0] = f'GGUF v{ver}{" big-endian" if r.e == ">" else ""}, {nkv} keys, {nt} tensors, {human}'
        if nkv * 13 + nt * 24 > size or nkv > 100_000 or nt > 1_000_000:
            raise Bad(f'header claims {nkv} keys and {nt} tensors, absurd for a model file (overflow bait)')

        align, seen, counts, ids = 32, set(), {}, {}
        for _ in range(nkv):
            key = r.raw().decode('utf-8', 'replace')
            typ = r.num('I')
            start, r.longest = r.o, 0
            val = r.value(typ)
            if typ == ARRAY:
                counts[key] = val
            elif key.startswith('tokenizer.ggml.') and key.endswith('_token_id'):
                ids[key] = val
            if key in seen:
                add('HIGH', key, 'duplicate key, a viewer and the runtime may read different values')
            seen.add(key)
            if not re.fullmatch(r'[\x21-\x7e]{1,256}', key):
                add('REVIEW', key, 'unusual key name')
            if typ == STRING and (key.startswith(TPL) or re.search('template|prompt', key, re.I)):
                tpls[key] = val.decode('utf-8', 'replace')
                digest = hashlib.sha256(val).hexdigest()[:16]
                if len(lines) < 24:
                    lines.append(f'{clean(key, 60)}: {len(tpls[key])} chars, sha256 {digest}')
                check_template(key, tpls[key], add)
            elif key == 'general.alignment':
                align = val
            elif key == 'tokenizer.ggml.tokens' and typ == ARRAY:
                lines.append(f'vocab: {val} tokens, sha256 {hashlib.sha256(m[start:r.o]).hexdigest()[:16]}')
                if r.longest > 65536:
                    add('REVIEW', key, f'one token is {r.longest} bytes long (overflow bait)')
            if not key.startswith('tokenizer.') and r.o - start > 1 << 20:
                add('REVIEW', key, f'{r.o - start} byte blob in metadata')
        if TPL not in tpls:
            add('info', TPL, 'no chat template in the file, the runtime will pick its own')
        vocab = counts.get('tokenizer.ggml.tokens')
        if vocab is not None:  # per-token arrays and special token ids must fit the vocab
            for key in ('tokenizer.ggml.scores', 'tokenizer.ggml.token_type'):
                if counts.get(key, vocab) != vocab:
                    add('REVIEW', key, f'{counts[key]} entries for {vocab} tokens '
                        '(out-of-bounds bait or a broken conversion)')
            for key, val in ids.items():
                if not isinstance(val, int) or not 0 <= val < vocab:
                    add('REVIEW', key, f'token id {val!r} is outside the vocab of {vocab} tokens')
        if not isinstance(align, int) or align <= 0 or align & (align - 1):
            add('HIGH', 'general.alignment', f'invalid alignment {align!r} (parser crash bait)')
            align = 32

        tens, names, unknown, dups = [], set(), set(), 0
        for _ in range(nt):
            name = r.raw()
            ndim = r.num('I')
            if ndim > 4:
                raise Bad(f'tensor {clean(name.decode("utf-8", "replace"), 60)!r} claims {ndim} dimensions, '
                          'max is 4 (overflow bait)')
            count = 1
            for _ in range(ndim):
                count *= r.num('Q')
            typ, off = r.num('I'), r.num('Q')
            if count >> 48:
                raise Bad(f'tensor {clean(name.decode("utf-8", "replace"), 60)!r} claims {count} elements '
                          '(overflow bait)')
            dups += name in names
            names.add(name)
            per, width = QSIZE.get(typ, (1, None))
            if width is None:
                unknown.add(typ)
            tens.append((off, None if width is None else count * width // per))
        if dups:
            add('REVIEW', 'tensors', f'{dups} duplicate tensor name(s)')
        if unknown:
            add('REVIEW', 'tensors', f'unknown tensor type(s) {sorted(unknown)}, sizes not checked '
                '(newer quant format than this scanner knows, or junk)')

        if not partial:  # layout: tensors must be packed back to back, and nothing may follow the last one
            data = r.o + -r.o % align
            end, sized, holes, hole_bytes, bad = 0, True, 0, 0, 0
            for off, nbytes in sorted(tens, key=lambda x: x[0]):
                if off % align or off < end:
                    bad += 1
                elif sized and off - end >= align:
                    holes, hole_bytes = holes + 1, hole_bytes + off - end
                sized = nbytes is not None
                end = max(end, off + (nbytes or 0))
            if bad:
                add('REVIEW', 'tensors', f'{bad} tensor(s) misaligned or overlapping another tensor')
            if holes:
                add('REVIEW', 'tensors', f'{holes} gap(s) between tensors holding {hole_bytes} unaccounted bytes')
            used = data + end if tens else r.o
            if size < used:
                add('REVIEW', 'tensors', f'tensor data runs {used - size} bytes past the end of the file '
                    '(truncated download or malformed)')
            elif sized:
                pad = -used % align
                tail = bytes(m[used:used + pad + 4096]).lstrip(b'\0')  # skip alignment padding
                if size - used > pad or tail:
                    kind = next((v for k, v in MAGIC.items() if tail.startswith(k)), None)
                    add('HIGH' if kind else 'REVIEW', 'container', f'{size - used} bytes after the last tensor, '
                        + (f'content looks like: {kind}' if kind else f'starting with {tail[:8].hex() or "zeros"}'))
    except Bad as e:
        if partial:
            add('REVIEW', 'container', f'metadata is cut off, fetch a larger piece of the file ({e})')
        else:
            add('HIGH', 'container', str(e))
    return lines, finds, tpls


def main():
    ap = argparse.ArgumentParser(description='Static backdoor triage for GGUF model files.')
    ap.add_argument('files', nargs='+')
    ap.add_argument('-d', '--dump', action='store_true', help='print the chat template and exit')
    ap.add_argument('-k', '--key', default=TPL, help='template key for --dump (default %(default)s)')
    ap.add_argument('-p', '--partial', action='store_true',
                    help='file is only the first part of a model: skip tensor layout checks')
    ap.add_argument('-q', '--quiet', action='store_true', help='hide [info] lines')
    args = ap.parse_args()
    worst, order = 0, {'HIGH': 0, 'REVIEW': 1, 'info': 2}
    for path in args.files:
        try:
            lines, finds, tpls = scan(path, args.partial)
        except OSError as e:
            print(f'{path}: {e}', file=sys.stderr)
            worst = max(worst, 1)
            continue
        if args.dump:
            if args.key not in tpls:
                sys.exit(f'{path}: no {args.key}')
            t = tpls[args.key]
            if sys.stdout.isatty():  # never send raw control characters to a terminal
                t = ''.join(c if c.isprintable() or c in '\n\t' else f'<U+{ord(c):04X}>' for c in t)
            sys.stdout.write(t)
            continue
        print(f'{clean(path, 200)}: {lines[0]}')
        for line in lines[1:]:
            print(f'  {line}')
        for sev, where, msg in sorted(finds, key=lambda f: order[f[0]]):
            if sev != 'info' or not args.quiet:
                print(f'  [{sev}] {clean(where, 60)}: {msg}')
        high = sum(f[0] == 'HIGH' for f in finds)
        review = sum(f[0] == 'REVIEW' for f in finds)
        print(f'  => {high} HIGH, {review} to review' if high or review else '  => nothing found by static checks')
        worst = max(worst, 2 if high else 1 if review else 0)
    sys.exit(worst)


if __name__ == '__main__':
    main()
