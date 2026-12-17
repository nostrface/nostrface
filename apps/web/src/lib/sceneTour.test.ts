import { expect, it } from "vitest";
import { Vector3 } from "three";
import { SceneTour, forestRoute, galaxyRoute, type TourCaption } from "./sceneTour";

it("tracks through an opposing heading without reversing mid-blend", () => {
  const tour = new SceneTour();
  const eye = new Vector3(0, 2, 10);
  const target = new Vector3();
  tour.restart();
  for (let i = 0; i < 150; i++) {
    const before = eye.clone();
    tour.frame(1/30, eye, target, (_, __, u, pose) => {
      pose.angle = Math.PI - 0.2 + u;
      pose.distance = 10;
      pose.elevation = 2;
      return {key: "moving"};
    }, () => {});
    expect(eye.distanceTo(before)).toBeLessThan(1);
  }
});

it("tours the ground and pollen trail and features another family on the next lap", () => {
  const tour = new SceneTour();
  const eye = new Vector3(0, 8, 20);
  const target = new Vector3();
  const a = new Vector3(), b = new Vector3(12, 0, 0);
  const route = forestRoute(["oak","oak","pine"].map((form, i) => ({
    origin: i ? b : a, height: 12, canopyRadius: 4, form, rootLabel: form + i,
  })), [[a,b]], () => "pandora-night");
  const labels: TourCaption[] = [];
  tour.restart();
  for (let i = 0; i < 46*30; i++) {
    tour.frame(1/30, eye, target, route, c => labels.push(c));
    expect(eye.y).toBeGreaterThan(0);
  }
  expect(labels.map(c => c.key)).toEqual(["tour.family","skin.pandora-night","tour.pollen",
    "tour.canopy","tour.overview","tour.family"]);
  expect(labels[5].model).toBe("pine2");
});

it("skips to a moving model, follows its orbit and releases the camera on stop", () => {
  const tour = new SceneTour();
  const eye = new Vector3(0, 8, 20);
  const target = new Vector3();
  const position = new Vector3(20, 0, 10);
  const route = galaxyRoute([{group: {position}, node: {m: {modelId: "A"}, health: {seeders: 3}}}], () => "nebula");
  const labels: TourCaption[] = [];
  const tick = () => tour.frame(0.1, eye, target, route, c => labels.push(c));
  tour.restart();
  tour.next();
  tick();
  tour.next();
  for (let i = 0; i < 40; i++) tick();
  position.x++;
  tick();
  expect(target).toEqual(position);
  expect(labels.map(c => c.key)).toEqual(["tour.packets","tour.orbit"]);
  tour.active = false;
  const before = eye.clone();
  tick();
  expect(eye).toEqual(before);
});
