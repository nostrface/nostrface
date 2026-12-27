# NostrFace CLI installer for Windows PowerShell — https://nostrface.co/install.ps1
# Usage:
#   irm https://nostrface.co/install.ps1 | iex
# Optional overrides:
#   $env:NF_FLAVOR = "rust"   # auto (default) | rust | go
#   $env:NOSTRFACE_BIN = "$env:LOCALAPPDATA\Programs\nostrface\bin"

& {
  $ErrorActionPreference = 'Stop'
  $origProgress = $ProgressPreference
  $ProgressPreference = 'SilentlyContinue'

  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.ServicePointManager]::SecurityProtocol
  } catch {
    # Ignore on newer .NET runtimes where TLS 1.2/1.3 are already enforced
  }

  function Write-Nf([string]$Message) {
    Write-Host "[nostrface] $Message"
  }

  function Fail-Nf([string]$Message) {
    throw "[nostrface] error: $Message"
  }

  $Flavor = if ($env:NF_FLAVOR) { $env:NF_FLAVOR.Trim().ToLowerInvariant() } else { 'auto' }
  $DefaultBin = if ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA 'Programs\nostrface\bin'
  } elseif ($env:USERPROFILE) {
    Join-Path $env:USERPROFILE '.local\bin'
  } else {
    Fail-Nf 'Neither LOCALAPPDATA nor USERPROFILE is set.'
  }
  $BinDir = if ($env:NOSTRFACE_BIN) { $env:NOSTRFACE_BIN } else { $DefaultBin }

  $RawArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  switch -Regex ($RawArch) {
    '^(AMD64|x86_64)$' { $GoArch = 'amd64'; $RustTarget = 'x86_64-pc-windows-msvc' }
    '^ARM64$'          { $GoArch = 'arm64'; $RustTarget = 'x86_64-pc-windows-msvc' }
    default            { Fail-Nf "Unsupported Windows CPU architecture: $RawArch (expected AMD64 or ARM64)" }
  }

  $TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("nostrface-install-" + [System.Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

  function Verify-NfSha256([string]$FilePath, [string]$SumsPath, [string]$AssetName) {
    if (-not (Test-Path -LiteralPath $SumsPath)) {
      Fail-Nf "Missing SHA256SUMS file while verifying $AssetName"
    }
    $expected = $null
    foreach ($line in Get-Content -LiteralPath $SumsPath) {
      $trimmed = $line.Trim()
      if (-not $trimmed) { continue }
      if ($trimmed -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
        $hash = $Matches[1].ToLowerInvariant()
        $file = ($Matches[2].Trim() -replace '^.*/', '')
        if ($file -eq $AssetName) {
          $expected = $hash
          break
        }
      }
    }
    if (-not $expected) {
      Fail-Nf "SHA-256 entry for $AssetName not found in SHA256SUMS"
    }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $FilePath).Hash.ToLowerInvariant()
    if ($actual -ne $expected) {
      Fail-Nf "SHA-256 mismatch for $AssetName (got $actual, expected $expected)"
    }
    Write-Nf "Verified SHA-256 ($AssetName)"
  }

  function Install-NfBinaryFile([string]$SourcePath, [string]$DestName) {
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    $destPath = Join-Path $BinDir $DestName
    $oldPath = "$destPath.old"
    if (Test-Path -LiteralPath $oldPath) {
      Remove-Item -LiteralPath $oldPath -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $destPath) {
      try {
        Remove-Item -LiteralPath $destPath -Force -ErrorAction Stop
      } catch {
        Move-Item -LiteralPath $destPath -Destination $oldPath -Force
      }
    }
    Copy-Item -LiteralPath $SourcePath -Destination $destPath -Force
    if (Test-Path -LiteralPath $oldPath) {
      Remove-Item -LiteralPath $oldPath -Force -ErrorAction SilentlyContinue
    }
  }

  function Resolve-LatestGitHubTag([string]$Repo) {
    $headers = @{ 'User-Agent' = 'nostrface-install-ps1/1.0'; 'Accept' = 'application/vnd.github+json' }
    try {
      $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers -TimeoutSec 20
      if ($rel -and $rel.tag_name -and ($rel.tag_name -match '^v')) {
        return [string]$rel.tag_name
      }
    } catch {
      # Fallback to HTML redirect resolution when GitHub API rate-limits anonymous IPs
    }
    $req = [System.Net.HttpWebRequest]::Create("https://github.com/$Repo/releases/latest")
    $req.Method = 'HEAD'
    $req.AllowAutoRedirect = $true
    $req.UserAgent = 'nostrface-install-ps1/1.0'
    $req.Timeout = 20000
    $resp = $req.GetResponse()
    try {
      $finalUri = $resp.ResponseUri.AbsoluteUri.TrimEnd('/')
    } finally {
      $resp.Close()
    }
    $tag = ($finalUri -split '/')[-1]
    if ($tag -match '^v') { return $tag }
    return $null
  }

  function Install-NfRust {
    $tag = Resolve-LatestGitHubTag 'nostrface/nf-rs'
    if (-not $tag) { return $false }
    $asset = "nf-$tag-$RustTarget.zip"
    $base = "https://github.com/nostrface/nf-rs/releases/download/$tag"
    $zipPath = Join-Path $TmpDir $asset
    $sumsPath = Join-Path $TmpDir 'SHA256SUMS-rust'

    Write-Nf "Downloading native Rust CLI (nf-rs $tag, $RustTarget)..."
    Invoke-WebRequest -Uri "$base/$asset" -OutFile $zipPath -UseBasicParsing
    Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $sumsPath -UseBasicParsing
    Verify-NfSha256 -FilePath $zipPath -SumsPath $sumsPath -AssetName $asset

    $extractDir = Join-Path $TmpDir 'extract-rust'
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force

    $nfExe = Get-ChildItem -Path $extractDir -Filter 'nf.exe' -Recurse -File | Select-Object -First 1
    if (-not $nfExe) { return $false }
    Install-NfBinaryFile -SourcePath $nfExe.FullName -DestName 'nf.exe'

    $nfRelayExe = Get-ChildItem -Path $extractDir -Filter 'nf-relay.exe' -Recurse -File | Select-Object -First 1
    if ($nfRelayExe) {
      Install-NfBinaryFile -SourcePath $nfRelayExe.FullName -DestName 'nf-relay.exe'
      Write-Nf "Installed: $BinDir\nf.exe + $BinDir\nf-relay.exe (nf-rs $tag, zero runtime)"
    } else {
      Write-Nf "Installed: $BinDir\nf.exe (nf-rs $tag, zero runtime)"
    }
    return $true
  }

  function Install-NfGo {
    $candidates = if ($GoArch -eq 'arm64') { @('nf-windows-arm64.exe', 'nf-windows-amd64.exe') } else { @('nf-windows-amd64.exe') }
    $base = 'https://github.com/nostrface/nf-go/releases/latest/download'
    $sumsPath = Join-Path $TmpDir 'SHA256SUMS-go'
    Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile $sumsPath -UseBasicParsing

    foreach ($asset in $candidates) {
      $exePath = Join-Path $TmpDir $asset
      $downloaded = $false
      try {
        Write-Nf "Downloading static Go CLI (nf-go, $asset)..."
        Invoke-WebRequest -Uri "$base/$asset" -OutFile $exePath -UseBasicParsing
        $downloaded = $true
      } catch {
        continue
      }
      if ($downloaded) {
        # Fail closed on checksum mismatch — never fall through to another asset after tampering.
        Verify-NfSha256 -FilePath $exePath -SumsPath $sumsPath -AssetName $asset
        Install-NfBinaryFile -SourcePath $exePath -DestName 'nf.exe'
        Write-Nf "Installed: $BinDir\nf.exe (nf-go, zero runtime)"
        return $true
      }
    }
    return $false
  }

  try {
    $installed = $false
    switch ($Flavor) {
      'auto' {
        try { $installed = Install-NfRust } catch { $installed = $false }
        if (-not $installed) {
          try { $installed = Install-NfGo } catch { $installed = $false }
        }
        if (-not $installed) {
          Fail-Nf "Could not install pre-built Windows binary for $RawArch. Check https://github.com/nostrface/nf-rs/releases"
        }
      }
      'rust' {
        $installed = Install-NfRust
        if (-not $installed) {
          Fail-Nf "Could not install nf-rs for $RustTarget. Check https://github.com/nostrface/nf-rs/releases"
        }
      }
      'go' {
        $installed = Install-NfGo
        if (-not $installed) {
          Fail-Nf "Could not install nf-go for windows/$GoArch. Check https://github.com/nostrface/nf-go/releases"
        }
      }
      default {
        Fail-Nf "Unknown NF_FLAVOR='$Flavor' (expected auto, rust, or go)"
      }
    }

    # Ensure $BinDir is on both User PATH (persistent) and current session $env:Path
    $normBin = $BinDir.TrimEnd('\')
    $sessionParts = ($env:Path -split ';') | Where-Object { $_ -ne '' }
    $inSession = $false
    foreach ($p in $sessionParts) {
      if ($p.TrimEnd('\').Equals($normBin, [System.StringComparison]::OrdinalIgnoreCase)) {
        $inSession = $true
        break
      }
    }
    if (-not $inSession) {
      $env:Path = "$BinDir;$env:Path"
    }

    try {
      $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
      $userParts = if ($userPath) { ($userPath -split ';') | Where-Object { $_ -ne '' } } else { @() }
      $inUser = $false
      foreach ($p in $userParts) {
        if ($p.TrimEnd('\').Equals($normBin, [System.StringComparison]::OrdinalIgnoreCase)) {
          $inUser = $true
          break
        }
      }
      if (-not $inUser) {
        $nextUserPath = if ($userPath -and $userPath.Trim() -ne '') {
          "$($userPath.TrimEnd(';'));$BinDir"
        } else {
          $BinDir
        }
        [Environment]::SetEnvironmentVariable('Path', $nextUserPath, 'User')
        Write-Nf "Added $BinDir to your Windows User PATH."
      }
    } catch {
      Write-Nf "Note: could not persist User PATH automatically. Add $BinDir to your PATH."
    }

    Write-Nf ''
    Write-Nf 'Try it now:'
    Write-Nf '  nf --version'
    Write-Nf '  nf ui --local-relay         # local web dashboard (http://127.0.0.1:8765/ui) + SQLite relay'
    Write-Nf '  nf search "qwen"'
    Write-Nf '  nf pledge                   # interactive autopilot seeder (capped disk + upload)'
    Write-Nf '  nf pull Qwen/Qwen3-8B-GGUF --seed'
  } finally {
    $ProgressPreference = $origProgress
    if (Test-Path -LiteralPath $TmpDir) {
      Remove-Item -LiteralPath $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}
