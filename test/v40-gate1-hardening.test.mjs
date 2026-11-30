import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { prepareScene } from '../src/authoring.js';
import { evaluateDocument } from '../scripts/author-scene.mjs';
import { evaluateObservables } from '../src/observables.js';
import { componentTangentCircles, installBenchEndpointAudit, rayNearTangentCircle } from '../src/native-bench-common.js';
import { mirrorEndpoints } from '../src/contract.js';
import { buildOpticalBenchNativeWitness, runOpticalBenchNativeWitness } from '../src/optical-bench-witness.js';
import { createQualifiedBundle, initialQualification } from '../src/qualification.js';
import { runParameterSweep } from '../src/parameter-sweep.js';

const require = createRequire(import.meta.url);
const core = require('../dist/test-core.cjs');

const v40 = (components, extra = {}) => ({
  model: 'native-optical-bench',
  lengthUnit: 'mm',
  backgroundIndex: 1,
  components,
  ...extra
});

test('Gate 1 F1: v40 physical-arc and struck-face tangency eliminates phantom-circle false rejections while keeping real tangent/boundary refusals', async () => {
  // 1. Admission: horizontal ray 90 mm above circular-arc-mirror (R=100, ap=20, physical y in [-10, 10]) -> admitted & completed.
  const arcMiss = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 100, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 100, y: 0, normalDeg: 180, radius: 100, apertureHeight: 20 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 150, y: 100, orientationDeg: 90, length: 20 } }
  ]));
  const arcMissRun = evaluateDocument(arcMiss.document, core, [{ id: 'd1', kind: 'detector-crossings', componentId: 'D1' }]);
  assert.equal(arcMissRun.summary.executionPassed, true);
  assert.equal(arcMissRun.summary.observations.v40EndpointsVerified, true);
  assert.equal(arcMissRun.summary.observations.detectorsById.D1.crossings, 1);

  // 2. Admission: horizontal ray 40 mm above spherical-lens (R=50,50, ap=20) -> admitted & completed.
  const lensMiss = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 50, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'G1', type: 'spherical-lens', parameters: { x: 50, y: 0, apertureHeight: 20, centerThickness: 6, frontRadius: 50, backRadius: 50, insideIndex: 1.5, outsideIndex: 1, partialReflection: false } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 100, y: 50, orientationDeg: 90, length: 20 } }
  ]));
  const lensMissRun = evaluateDocument(lensMiss.document, core, [{ id: 'd1', kind: 'detector-crossings', componentId: 'D1' }]);
  assert.equal(lensMissRun.summary.executionPassed, true);
  assert.equal(lensMissRun.summary.observations.v40EndpointsVerified, true);

  // 3. Discriminating struck-face hook regressions (isolated installBenchEndpointAudit hooks separating onRayIncident vs auditRayState):
  //    Flat-front concave-back lens: x=0, y=0, ap=30, d=4, frontRadius=null, backRadius=-20.
  //    Back generating circle C=(22, 0), R=20, retained physical arc on the left (apex (2, 0)).
  //    At flat front face hit F=(-2, 5), direction d=(-0.3997649335943225, 0.9166176944988172) has:
  //      ahead = -14.177446878757827 < 0, perp = 20.000000000000004 (within 0.01 mm of R=20),
  //      and its backward foot pClosest = (3.6676461100236573, -7.9952986718864505) lies ON the retained physical back arc!
  const flatConcaveDoc = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: -30, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'L1', type: 'spherical-lens', parameters: { x: 0, y: 0, apertureHeight: 30, centerThickness: 4, frontRadius: null, backRadius: -20, insideIndex: 1.5, outsideIndex: 1, partialReflection: false } }
  ])).document;
  const dBackTangent = { x: -0.3997649335943225, y: 0.9166176944988172 };
  const hitFlatNative = { x: -2, y: -5 }; // y-down native coords for F=(-2, 5)
  const hitBackArcNative = { x: 3.6676461100236573, y: 7.9952986718864505 }; // y-down native coords for (3.6676..., -7.9953...)
  const makeAuditHarness = (onIncidentImpl) => {
    const mockLens = { onRayIncident: onIncidentImpl };
    const mockSrc = { onSimulationStart: () => ({ newRays: [] }) };
    const scene = { objs: [mockSrc, mockLens] };
    const idMap = new Map([['S1', 0], ['L1', 1]]);
    const audit = installBenchEndpointAudit(flatConcaveDoc, scene, idMap, mirrorEndpoints, {
      versionTag: 'v40',
      key: 'v40EndpointsVerified',
      isRedirector: c => c.type === 'spherical-lens',
      physicalArcOnly: true
    });
    return { mockLens, audit };
  };
  const nativeRayAt = (originYUp, dirYUp) => ({
    p1: { x: originYUp.x, y: -originYUp.y },
    p2: { x: originYUp.x + dirYUp.x, y: -(originYUp.y + dirYUp.y) }
  });

  // 3a. Discriminates onRayIncident unstruck-face filter: ray hitting FLAT face F=(-2,5) whose line is backward-tangent
  //     to the unstruck back-arc (absorbed so auditRayState is not invoked). Fails if the onRayIncident face filter is removed!
  {
    const { mockLens, audit } = makeAuditHarness(() => ({ isAbsorbed: true }));
    mockLens.onRayIncident(nativeRayAt({ x: -2, y: 5 }, dBackTangent), 0, hitFlatNative);
    assert.equal(audit.finish(), null);
  }

  // 3b. Discriminates auditRayState outgoing sameCurvedFace check: safe normal-incidence hit at FLAT face F=(-2,5)
  //     producing outgoing reflected ray along dBackTangent (allowBehind=false -> null; reverting to broad sameBody fails!).
  {
    const { mockLens, audit } = makeAuditHarness((ray) => {
      const out = nativeRayAt({ x: -2, y: 5 }, dBackTangent);
      ray.p1 = out.p1;
      ray.p2 = out.p2;
      return {};
    });
    mockLens.onRayIncident(nativeRayAt({ x: -10, y: 5 }, { x: 1, y: 0 }), 0, hitFlatNative);
    assert.equal(audit.finish(), null);
  }

  // 3c. Positive refusal controls on the STRUCK curved back-arc at (3.6676..., -7.9953...):
  //     BOTH onRayIncident AND outgoing auditRayState MUST fail closed when the struck curved face is grazed!
  {
    const { mockLens, audit } = makeAuditHarness(() => ({ isAbsorbed: true }));
    mockLens.onRayIncident(nativeRayAt({ x: 3.6676461100236573, y: -7.9952986718864505 }, dBackTangent), 0, hitBackArcNative);
    assert.match(audit.finish() || '', /within 0\.01 mm of tangency/);
  }
  {
    const { mockLens, audit } = makeAuditHarness((ray) => {
      const out = nativeRayAt({ x: 3.6676461100236573, y: -7.9952986718864505 }, dBackTangent);
      ray.p1 = out.p1;
      ray.p2 = out.p2;
      return {};
    });
    mockLens.onRayIncident(nativeRayAt({ x: 10, y: -7.9952986718864505 }, { x: -1, y: 0 }), 0, hitBackArcNative);
    assert.match(audit.finish() || '', /within 0\.01 mm of tangency/);
  }

  // 4. Runtime reflected ray passing 40 mm above spherical-lens and 40 mm above circular-arc-mirror -> both complete cleanly.
  const rtLens = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 20, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 90 } },
    { id: 'M1', type: 'plane-mirror', parameters: { x: 0, y: 50, orientationDeg: 45, length: 10 } },
    { id: 'G1', type: 'spherical-lens', parameters: { x: 50, y: 0, apertureHeight: 20, centerThickness: 6, frontRadius: 50, backRadius: 50, insideIndex: 1.5, outsideIndex: 1, partialReflection: false } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 100, y: 50, orientationDeg: 90, length: 20 } }
  ]));
  const rtLensRun = evaluateDocument(rtLens.document, core, [{ id: 'd1', kind: 'detector-crossings', componentId: 'D1' }]);
  assert.equal(rtLensRun.summary.executionPassed, true);
  assert.equal(rtLensRun.summary.observations.v40EndpointsVerified, true);

  const rtArc = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 20, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 90 } },
    { id: 'M0', type: 'plane-mirror', parameters: { x: 0, y: 50, orientationDeg: 45, length: 10 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 100, y: 0, normalDeg: 180, radius: 50, apertureHeight: 20 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 150, y: 50, orientationDeg: 90, length: 20 } }
  ]));
  const rtArcRun = evaluateDocument(rtArc.document, core, [{ id: 'd1', kind: 'detector-crossings', componentId: 'D1' }]);
  assert.equal(rtArcRun.summary.executionPassed, true);
  assert.equal(rtArcRun.summary.observations.v40EndpointsVerified, true);

  // 5. Real native v40 trace through flat-front concave-back lens where an oblique refracted ray crosses from back-arc
  //    to flat-front and exits cleanly without false tangency refusal on either face:
  const flatConcaveNative = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 20, y: -12, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 145 } },
    { id: 'L1', type: 'spherical-lens', parameters: { x: 0, y: 0, apertureHeight: 30, centerThickness: 4, frontRadius: null, backRadius: -20, insideIndex: 1.5, outsideIndex: 1, partialReflection: false } },
    { id: 'D1', type: 'ray-detector', parameters: { x: -20, y: 0, orientationDeg: 90, length: 60 } }
  ]));
  const fcRun = evaluateDocument(flatConcaveNative.document, core, [{ id: 'd1', kind: 'detector-crossings', componentId: 'D1' }]);
  assert.equal(fcRun.summary.executionPassed, true);
  assert.equal(fcRun.summary.observations.v40EndpointsVerified, true);

  // 6. Real physical-arc tangency controls MUST STILL BE REJECTED at admission and runtime:
  //    (a) Vertical ray grazing physical circular-arc-mirror vertex (100, 0) within 0.005 mm:
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 99.995, y: -30, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 90 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 100, y: 0, normalDeg: 180, radius: 50, apertureHeight: 20 } }
  ])), /within 0\.01 mm of tangency/);

  //    (b) Vertical ray grazing physical spherical-lens front apex (x = 47) within 0.005 mm:
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 46.995, y: -30, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 90 } },
    { id: 'G1', type: 'spherical-lens', parameters: { x: 50, y: 0, apertureHeight: 20, centerThickness: 6, frontRadius: 50, backRadius: 50, insideIndex: 1.5, outsideIndex: 1, partialReflection: false } }
  ])), /within 0\.01 mm of tangency/);

  //    (c) Runtime reflected ray grazing physical circular-arc-mirror vertex within 0.005 mm -> fails closed:
  const rtGrazing = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 50, y: -30, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'M0', type: 'plane-mirror', parameters: { x: 99.995, y: -30, orientationDeg: 45, length: 10 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 100, y: 0, normalDeg: 180, radius: 50, apertureHeight: 20 } }
  ]));
  const rtGrazingRun = evaluateDocument(rtGrazing.document, core);
  assert.equal(rtGrazingRun.summary.executionPassed, false);
  assert.equal(rtGrazingRun.summary.observations, null);
  assert.equal(rtGrazingRun.report.native.diagnostics.v40EndpointsVerified, false);

  //    (d) Astra arc-boundary control: near-tangent ray whose perpendicular foot lies slightly outside the retained arc
  //        while its circle intersection enters inside the arc -> caught by BOTH rayNearTangentCircle AND admission guards!
  const arcComp = { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 100, y: 0, normalDeg: 180, radius: 100, apertureHeight: 20 } };
  const [tc] = componentTangentCircles(arcComp, { physicalArcOnly: true });
  // Generating circle center is (0, 0), R = 100; arc spans theta in [-asin(0.1), +asin(0.1)] around +x (y in [-10, 10]).
  // Pick a line at angle alpha = asin(0.1) + 0.005 rad from +x, perpendicular distance perp = 99.995 < 100:
  // pClosest is at theta = asin(0.1) + 0.005 (0.5 mm ABOVE arc endpoint, outside clearance=0.01!),
  // while halfChord = sqrt(100^2 - 99.995^2) ~= 1.00 mm so one circle intersection lies ~0.5 mm INSIDE the retained arc!
  const alpha = Math.asin(0.1) + 0.005;
  const nRay = { x: Math.cos(alpha), y: Math.sin(alpha) };
  const dRay = { x: Math.sin(alpha), y: -Math.cos(alpha) }; // traveling downward into arc from above
  const pClosest = { x: 99.995 * nRay.x, y: 99.995 * nRay.y };
  const origin = { x: pClosest.x - 40 * dRay.x, y: pClosest.y - 40 * dRay.y };
  assert.equal(rayNearTangentCircle(origin, dRay, tc, 0.01, false), true);
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: origin.x, y: origin.y, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: Math.atan2(dRay.y, dRay.x) * 180 / Math.PI } },
    arcComp
  ])), /within 0\.01 mm/);

  // 7. Legacy non-v40 default preserves full-circle behavior (no tc.arc attached):
  const [legacyTc] = componentTangentCircles(arcComp);
  assert.equal(legacyTc.arc, undefined);
});

test('Gate 1 N1: v40 rejects rotated circular-arc-mirror whose retained cardinal extremum escapes +/-10000 mm and admits adjacent in-bounds control', () => {
  // Exact Astra N1 concave rotated reproduction (reaches (10000.2, 0)):
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 9800, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 9996.792582628908, y: 25.881904510252074, normalDeg: -165, radius: 100, apertureHeight: 68.40402866513374 } }
  ])), /Derived curved-mirror points exceed coordinate bounds/);

  // Rotated convex mirror (negative radius) escaping +x > 10000:
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 9800, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 9996.792582628908, y: 25.881904510252074, normalDeg: 15, radius: -100, apertureHeight: 68.40402866513374 } }
  ])), /Derived curved-mirror points exceed coordinate bounds/);

  // Rotated mirror escaping +y > 10000:
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 9800, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 90 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: -25.881904510252074, y: 9996.792582628908, normalDeg: -75, radius: 100, apertureHeight: 68.40402866513374 } }
  ])), /Derived curved-mirror points exceed coordinate bounds/);

  // Adjacent in-bounds control shifted 0.3 mm inward (cardinal extremum at (9999.9, 0)) -> admitted & completed:
  const ok = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 9800, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 9996.492582628908, y: 25.881904510252074, normalDeg: -165, radius: 100, apertureHeight: 68.40402866513374 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 9900, y: 0, orientationDeg: 90, length: 200 } }
  ]));
  const run = evaluateDocument(ok.document, core, [{ id: 'r1', kind: 'mirror-reflections', componentId: 'M1' }]);
  assert.equal(run.summary.executionPassed, true);
  assert.equal(run.summary.observations.v40EndpointsVerified, true);
  assert.equal(run.summary.observations.reflectionsById.M1, 1);
});

test('Gate 1 F9: v40 ideal-curved-mirror exact finite-segment clearance matrix across all 5 sites and native execution', async () => {
  // 1. Textbook JEE concave virtual-image setup (u = 15 < f = 25, ap = 40 -> inside old 20 mm disk) + exact Gaussian oracle:
  const virtualSetup = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 85, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 20 } },
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 100, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 50, y: 0, orientationDeg: 90, length: 80 } }
  ]));
  const vRun = evaluateDocument(virtualSetup.document, core, [{ id: 'h1', kind: 'detector-hit-events', componentId: 'D1' }]);
  assert.equal(vRun.summary.executionPassed, true);
  assert.equal(vRun.summary.observations.v40EndpointsVerified, true);
  const vObs = await evaluateObservables(virtualSetup.document, [{ id: 'h1', kind: 'detector-hit-events', componentId: 'D1' }], vRun.summary);
  // Virtual image at v = u*f/(u-f) = 15*25/(-10) = -37.5 mm behind mirror -> x_img = 137.5, y_img = 0.
  // Ray hits mirror at (100, 15*tan(20 deg)), diverges from (137.5, 0) to x = 50 -> yDet = yHit * (137.5 - 50) / 37.5.
  const yHitExpected = 15 * Math.tan(20 * Math.PI / 180);
  const yDetExpected = yHitExpected * (87.5 / 37.5);
  assert.ok(Math.abs(vObs.results[0].value[0].pointMm.y - yDetExpected) < 1e-9);

  // Source < 0.01 mm from segment -> rejected:
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 99.995, y: 5, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 100, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } }
  ])), /Point source must lie at least 0\.01 mm from ideal-curved-mirror surface/);

  // 2. Parallel beam inside old disk but clear -> admitted; crossing segment -> rejected:
  assert.doesNotThrow(() => prepareScene(v40([
    { id: 'B1', type: 'parallel-beam', parameters: { x: 90, y: 0, width: 12, directionDeg: 0, brightness: 0.2 } },
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 100, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } }
  ])));
  assert.throws(() => prepareScene(v40([
    { id: 'B1', type: 'parallel-beam', parameters: { x: 100, y: 0, width: 12, directionDeg: 90, brightness: 0.2 } },
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 100, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } }
  ])), /Parallel emitter must lie at least 0\.01 mm from ideal-curved-mirror surface/);

  // 3. Ideal-ideal pair: crossing perpendicular segments MUST be rejected (tests segmentsIntersect before separatedSegmentDistance!):
  const srcFar = { id: 'S1', type: 'point-source', parameters: { x: -50, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } };
  assert.throws(() => prepareScene(v40([
    srcFar,
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 0, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 20 } },
    { id: 'M2', type: 'ideal-curved-mirror', parameters: { x: 0, y: 0, normalDeg: 90, focalLength: 25, apertureHeight: 20 } }
  ])), /Ideal curved mirrors must be separated by at least 0\.01 mm/);
  // Clear parallel ideal-ideal pair with overlapping old disks (x=0 and x=10, ap=40):
  assert.doesNotThrow(() => prepareScene(v40([
    srcFar,
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 0, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } },
    { id: 'M2', type: 'ideal-curved-mirror', parameters: { x: 10, y: 0, normalDeg: 0, focalLength: 25, apertureHeight: 40 } }
  ])));

  // 4. Mixed ideal-arc pair: symmetric in BOTH orders [ideal, arc] and [arc, ideal]:
  const idealM = { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 0, y: 0, normalDeg: 0, focalLength: 25, apertureHeight: 40 } };
  const arcM = { id: 'M2', type: 'circular-arc-mirror', parameters: { x: 15, y: 0, normalDeg: 180, radius: 50, apertureHeight: 40 } };
  assert.doesNotThrow(() => prepareScene(v40([srcFar, idealM, arcM])));
  assert.doesNotThrow(() => prepareScene(v40([srcFar, arcM, idealM])));
  const crossingArc = { id: 'M2', type: 'circular-arc-mirror', parameters: { x: 0, y: 0, normalDeg: 90, radius: 50, apertureHeight: 40 } };
  assert.throws(() => prepareScene(v40([srcFar, idealM, crossingArc])), /Curved mirrors must be separated by at least 0\.01 mm/);
  assert.throws(() => prepareScene(v40([srcFar, crossingArc, idealM])), /Curved mirrors must be separated by at least 0\.01 mm/);

  // 5. Arc-arc pair keeps conservative bounding-disk rule unchanged:
  assert.throws(() => prepareScene(v40([
    srcFar,
    { id: 'M1', type: 'circular-arc-mirror', parameters: { x: 0, y: 0, normalDeg: 0, radius: 50, apertureHeight: 40 } },
    { id: 'M2', type: 'circular-arc-mirror', parameters: { x: 30, y: 0, normalDeg: 180, radius: 50, apertureHeight: 40 } }
  ])), /Curved aperture bounding disks must be separated/);

  // 6. Finite-aperture transparent opening vs opaque arm, circle-blocker, and spherical-lens AABB preservation:
  //    Horizontal ideal mirror passing cleanly through vertical aperture's transparent opening -> admitted:
  const srcOffAxis = { id: 'S1', type: 'point-source', parameters: { x: -50, y: 2, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } };
  assert.doesNotThrow(() => prepareScene(v40([
    srcOffAxis,
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 0, y: 0, normalDeg: 90, focalLength: 25, apertureHeight: 20 } },
    { id: 'A1', type: 'finite-aperture', parameters: { x: 0, y: 0, orientationDeg: 90, length: 40, openingLength: 10 } }
  ])));
  //    Ideal mirror crossing opaque arm -> rejected:
  assert.throws(() => prepareScene(v40([
    srcFar,
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 0, y: 12, normalDeg: 90, focalLength: 25, apertureHeight: 20 } },
    { id: 'A1', type: 'finite-aperture', parameters: { x: 0, y: 0, orientationDeg: 90, length: 40, openingLength: 10 } }
  ])), /finite segment intersects or approaches ideal-curved-mirror/);
  //    Circle blocker inside old disk (clear of segment) -> admitted; touching segment -> rejected:
  assert.doesNotThrow(() => prepareScene(v40([
    srcFar,
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 0, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } },
    { id: 'CB1', type: 'circle-blocker', parameters: { x: 8, y: 0, radius: 3 } }
  ])));
  assert.throws(() => prepareScene(v40([
    srcFar,
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 0, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } },
    { id: 'CB1', type: 'circle-blocker', parameters: { x: 2.995, y: 0, radius: 3 } }
  ])), /opaque circle intersects or approaches ideal-curved-mirror/);
  //    Spherical-lens conservative AABB remains enforced (F12 unchanged):
  assert.throws(() => prepareScene(v40([
    srcFar,
    { id: 'L1', type: 'spherical-lens', parameters: { x: 50, y: 0, apertureHeight: 40, centerThickness: 4, frontRadius: -30, backRadius: -30, insideIndex: 1.5, outsideIndex: 1, partialReflection: false } },
    { id: 'M1', type: 'ideal-curved-mirror', parameters: { x: 44, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 4 } }
  ])), /Ideal curved mirror surface must lie outside dielectric body/);

  // 7. Native execution: convex focalLength=-25, rotated normalDeg=135, u=f, and back-side incidence (F8):
  for (const cfg of [
    { name: 'convex_close', s: { x: 90, y: 0, dir: 15 }, m: { x: 100, y: 0, normalDeg: 180, focalLength: -25, apertureHeight: 40 } },
    { name: 'rotated_concave', s: { x: 88, y: 12, dir: -45 }, m: { x: 100, y: 0, normalDeg: 135, focalLength: 25, apertureHeight: 40 } },
    { name: 'u_eq_f', s: { x: 75, y: 0, dir: 20 }, m: { x: 100, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } },
    { name: 'back_side_close', s: { x: 115, y: 0, dir: 160 }, m: { x: 100, y: 0, normalDeg: 180, focalLength: 25, apertureHeight: 40 } }
  ]) {
    const prep = prepareScene(v40([
      { id: 'S1', type: 'point-source', parameters: { x: cfg.s.x, y: cfg.s.y, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: cfg.s.dir } },
      { id: 'M1', type: 'ideal-curved-mirror', parameters: cfg.m }
    ]));
    const run = evaluateDocument(prep.document, core, [{ id: 'r1', kind: 'mirror-reflections', componentId: 'M1' }]);
    assert.equal(run.summary.executionPassed, true, cfg.name);
    assert.equal(run.summary.observations.v40EndpointsVerified, true, cfg.name);
    assert.equal(run.summary.observations.reflectionsById.M1, 1, cfg.name);
  }
});

test('Gate 1 F2: v40 prepareScene and witness-optical-bench accept valid rayDensity overrides and reject invalid values', async () => {
  for (const rd of [0.05, 0.2, 0.5, 1]) {
    const prep = prepareScene(v40([
      { id: 'S1', type: 'point-source', parameters: { x: 0, y: 0, brightness: 0.5 }, emission: { mode: 'directional', directionDeg: 0, angleDeg: 10 } },
      { id: 'D1', type: 'ray-detector', parameters: { x: 100, y: 0, orientationDeg: 90, length: 40 } }
    ], { rayDensity: rd }));
    assert.equal(prep.document.simulation.rayDensity, rd);
    assert.equal(prep.preparation.rayDensity, rd);
  }

  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } }
  ], { rayDensity: 0.01 })), /INVALID_INPUT|rayDensity must be in/);
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } }
  ], { rayDensity: 1.5 })), /INVALID_INPUT|rayDensity must be in/);
  assert.throws(() => prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 0, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } }
  ], { rayDensity: '0.5' })), /Expected a finite rayDensity/);

  // Density-dependent parallel-beam admission checks (default-valid brightness=0.2 rejects at explicit rayDensity=0.1;
  // width=10, brightness=0.04 rejects at rayDensity=0.05 half-sample threshold and admits at default density=0.2):
  assert.doesNotThrow(() => prepareScene(v40([
    { id: 'B1', type: 'parallel-beam', parameters: { x: -50, y: 0, width: 10, directionDeg: 0, brightness: 0.2 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 50, y: 0, orientationDeg: 90, length: 40 } }
  ])));
  assert.throws(() => prepareScene(v40([
    { id: 'B1', type: 'parallel-beam', parameters: { x: -50, y: 0, width: 10, directionDeg: 0, brightness: 0.2 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 50, y: 0, orientationDeg: 90, length: 40 } }
  ], { rayDensity: 0.1 })), /Beam brightness must not exceed ray density/);
  assert.doesNotThrow(() => prepareScene(v40([
    { id: 'B1', type: 'parallel-beam', parameters: { x: -50, y: 0, width: 10, directionDeg: 0, brightness: 0.04 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 50, y: 0, orientationDeg: 90, length: 40 } }
  ])));
  assert.throws(() => prepareScene(v40([
    { id: 'B1', type: 'parallel-beam', parameters: { x: -50, y: 0, width: 10, directionDeg: 0, brightness: 0.04 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 50, y: 0, orientationDeg: 90, length: 40 } }
  ], { rayDensity: 0.05 })), /half-integer threshold/);

  // End-to-end witness bridge with explicit rayDensity override:
  const stack = {
    format: 'opticsim-coaxial-paraxial-stack-facts-v1',
    model: 'coaxial-paraxial-optical-stack',
    signConvention: 'x-increasing',
    lengthUnit: 'mm',
    incidentIndex: 1,
    object: { x: 0, y: 0 },
    elements: [{ id: 'L1', type: 'thin-lens', x: 100, focalLength: 50 }]
  };
  const spec = {
    format: 'opticsim-optical-bench-native-witness-v1',
    query: { format: 'opticsim-coaxial-paraxial-stack-query-v1', kind: 'coaxial-stack-conjugate' },
    aperturesById: { L1: 40 },
    emitter: { mode: 'directional', directionDeg: 0, angleDeg: 4, brightness: 0.2 },
    detector: { x: 250, y: 0, orientationDeg: 90, length: 40 },
    rayDensity: 0.5
  };
  const plan = await buildOpticalBenchNativeWitness(stack, spec);
  assert.equal(plan.document.simulation.rayDensity, 0.5);
  const report = await runOpticalBenchNativeWitness(stack, spec, {
    execute: (doc, reqs) => evaluateDocument(doc, core, reqs)
  });
  assert.equal(report.native.executionPassed, true);
  assert.equal(report.native.v40EndpointsVerified, true);
  assert.equal(report.comparison.status, 'observed-ray-geometry-compared');
});

test('Gate 1 N2: runParameterSweep reports maxRayDepth=16 for v40 and keeps maxRayDepth=8 for legacy v4', async () => {
  const prepV40 = prepareScene(v40([
    { id: 'S1', type: 'point-source', parameters: { x: 1, y: 0, brightness: 0.5 }, emission: { mode: 'single-ray', directionDeg: 0 } },
    { id: 'D1', type: 'ray-detector', parameters: { x: 100, y: 0, orientationDeg: 90, length: 40 } }
  ]));
  const reqs = [{ id: 'd1', kind: 'detector-crossings', componentId: 'D1' }];
  const bundleV40 = await createQualifiedBundle(prepV40.document, initialQualification(prepV40.document, null, { inputSha256: '0'.repeat(64) }), reqs);
  const sweepV40 = await runParameterSweep(bundleV40, {
    format: 'opticsim-parameter-sweep-v1',
    expectedSceneSha256: bundleV40.sceneSha256,
    parameter: { id: 'S1', section: 'parameters', key: 'x', unit: 'mm' },
    values: [1, 2],
    observables: reqs
  }, {
    execute: (doc, r) => evaluateDocument(doc, core, r)
  });
  assert.equal(sweepV40.limits.maxRayDepth, 16);
  assert.equal(sweepV40.completedSamples, 2);

  // Legacy v4 scene keeps maxRayDepth=8 in sweep report:
  const prepV4 = prepareScene({
    lengthUnit: 'mm',
    components: [
      { id: 'S1', type: 'point-source', parameters: { x: 1, y: 0, brightness: 0.5 }, emission: { mode: 'directional', directionDeg: 0, angleDeg: 10 } },
      { id: 'D1', type: 'ray-detector', parameters: { x: 100, y: 0, orientationDeg: 90, length: 40 } }
    ]
  });
  const bundleV4 = await createQualifiedBundle(prepV4.document, initialQualification(prepV4.document, null, { inputSha256: '0'.repeat(64) }), reqs);
  const sweepV4 = await runParameterSweep(bundleV4, {
    format: 'opticsim-parameter-sweep-v1',
    expectedSceneSha256: bundleV4.sceneSha256,
    parameter: { id: 'S1', section: 'parameters', key: 'x', unit: 'mm' },
    values: [1, 2],
    observables: reqs
  }, {
    execute: (doc, r) => evaluateDocument(doc, core, r)
  });
  assert.equal(sweepV4.limits.maxRayDepth, 8);
  assert.equal(sweepV4.completedSamples, 2);
});
