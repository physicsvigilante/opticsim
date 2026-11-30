import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  EXPLORATION_PROPOSAL,
  explorationBundle,
  explorationContext,
  prepareExplorationProposal,
  browserExecution,
  snapshotScenario,
  compareExplorationSnapshots,
  nativeComparisonReadouts
} from '../src/exploration.js';
import { focusedExplorationContext } from '../src/focused-exploration-context.js';
import { evaluateDocument } from '../scripts/author-scene.mjs';

const core = createRequire(import.meta.url)('../dist/test-core.cjs');
const read = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'));
const bytes = x => Buffer.byteLength(JSON.stringify(x), 'utf8');

test('Gate 1 F6: v40 nativeComparisonReadouts includes beam-splitter-interactions at original index without renumbering existing explore-N IDs', async () => {
  const doc = read('scenes/v40-beam-splitter-bench.json');
  const before = JSON.stringify(doc);
  const readouts = nativeComparisonReadouts(doc);
  assert.equal(JSON.stringify(doc), before);

  // Exact original component-array indices preserved: S1=0, BS1=1, M1=2, D1=3, D2=4
  assert.deepEqual(readouts, [
    { id: 'explore-0', kind: 'source-emissions', componentId: 'S1' },
    { id: 'explore-1', kind: 'beam-splitter-interactions', componentId: 'BS1' },
    { id: 'explore-2', kind: 'mirror-reflections', componentId: 'M1' },
    { id: 'explore-3', kind: 'detector-crossings', componentId: 'D1' },
    { id: 'explore-4', kind: 'detector-crossings', componentId: 'D2' }
  ]);

  // Execute end-to-end via browserExecution -> snapshotScenario -> compareExplorationSnapshots
  const baseBundle = await explorationBundle(doc, null, readouts);
  const baseRun = evaluateDocument(baseBundle.scene, core, readouts);
  assert.equal(baseRun.summary.executionPassed, true);
  const baseExec = await browserExecution(baseBundle.scene, baseRun.summary.native.status, baseRun.report.native.diagnostics, readouts);
  const baseSnap = await snapshotScenario(baseBundle, baseExec, 'Baseline');
  const bsBase = baseSnap.results.results.find(r => r.id === 'explore-1');
  assert.equal(bsBase.kind, 'beam-splitter-interactions');
  assert.equal(bsBase.status, 'available');
  assert.equal(bsBase.method, 'native-observation');
  assert.ok(Number.isInteger(bsBase.value) && bsBase.value > 0);

  // Revise BS1.transmissionRatio and confirm guarded comparison evaluates explore-1 cleanly
  const revised = await prepareExplorationProposal(baseBundle, {
    format: EXPLORATION_PROPOSAL,
    expectedIntegritySha256: baseBundle.integritySha256,
    intent: 'Change BS1 transmissionRatio to 0.7 as a hypothetical.',
    action: 'revise',
    patch: { changes: [{ id: 'BS1', section: 'parameters', key: 'transmissionRatio', value: 0.7 }] }
  });
  const revRun = evaluateDocument(revised.child.scene, core, revised.child.observables);
  assert.equal(revRun.summary.executionPassed, true);
  const revExec = await browserExecution(revised.child.scene, revRun.summary.native.status, revRun.report.native.diagnostics, revised.child.observables);
  const revSnap = await snapshotScenario(revised.child, revExec, 'Higher transmission');
  const cmp = await compareExplorationSnapshots(baseSnap, revSnap);
  assert.equal(cmp.evidenceChecks.baseline.accepted, true);
  assert.equal(cmp.evidenceChecks.scenario.accepted, true);
  const bsEntry = cmp.entries.find(e => e.id === 'explore-1');
  assert.equal(bsEntry.kind, 'beam-splitter-interactions');
  assert.equal(bsEntry.comparison, 'sampled-native-comparison');
  assert.equal(bsEntry.baselineValue, bsBase.value);
  assert.equal(bsEntry.scenarioValue, bsBase.value);
  assert.equal(bsEntry.delta, 0);

  // Non-splitter v40 scene with ideal-lens keeps exact original indices (skipping ideal-lens without shifting)
  const bench = read('scenes/native-optical-bench.json');
  const benchReadouts = nativeComparisonReadouts(bench);
  for (const r of benchReadouts) {
    const idx = bench.physics.components.findIndex(c => c.id === r.componentId);
    assert.equal(r.id, 'explore-' + idx);
  }
});

test('Gate 1 F7a: v40 explorationContext is compact, drops legacy v1-v39/v10->v11 clutter, preserves browser proposal grammar, and stays focusedExplorationContext-compatible', async () => {
  const v40Doc = read('scenes/v40-beam-splitter-bench.json');
  const readouts = nativeComparisonReadouts(v40Doc);
  const v40Bundle = await explorationBundle(v40Doc, null, readouts);
  const question = 'Change BS1 transmissionRatio to 0.7 or add a blocker; inspect counts.';
  const full = await explorationContext(v40Bundle, question);
  const focused = await focusedExplorationContext(v40Bundle, question);

  // 1. Compactness & zero legacy leakage
  assert.ok(bytes(full) < 40000, `Expected compact v40 full context (< 40 KB), got ${bytes(full)} bytes`);
  assert.ok(bytes(focused) < bytes(full) * 0.5, `Expected v40 focused context (< 50% of full), got ${bytes(focused)} vs ${bytes(full)}`);
  assert.equal(Object.hasOwn(full.authoring, 'composition'), false);
  assert.equal(Object.hasOwn(full.authoring, 'finiteDielectricComposition'), false);
  assert.equal(Object.hasOwn(full.authoring, 'generalHybridBench'), false);
  assert.equal(Object.hasOwn(full.authoring, 'nativeGrinV25'), false);
  assert.equal(Object.hasOwn(full.qualifiedStructure, 'upgrade'), false);
  assert.doesNotMatch(full.responseContract.patch, /upgradeToSchemaVersion/);
  assert.match(full.responseContract.patch, /expectedIntegritySha256 at the proposal top level/);

  // 2. Preserved v40 authoring & browser proposal contract
  assert.equal(full.format, 'opticsim-exploration-context-v1');
  assert.equal(full.responseContract.format, EXPLORATION_PROPOSAL);
  assert.equal(full.responseContract.expectedIntegritySha256, v40Bundle.integritySha256);
  assert.equal(full.responseContract.action, 'revise | structure | observe');
  assert.equal(full.authoring.schemaVersion, 40);
  assert.equal(full.authoring.model, 'native-optical-bench');
  assert.equal(full.authoring.maxComponents, 16);
  assert.ok(full.authoring.opticalBench?.components?.['beam-splitter']);
  assert.ok(full.authoring.structuralRevisions);
  assert.equal(Object.keys(full.authoring.componentTypes).length, 16);
  for (const legacyOnly of ['planar-interface', 'semicircular-dielectric', 'graded-index-rectangle']) {
    assert.equal(Object.hasOwn(full.authoring.componentTypes, legacyOnly), false);
  }
  assert.deepEqual(full.authoring.componentTypes['ideal-lens'].parameters, ['x', 'y', 'focalLength', 'apertureHeight']);
  assert.deepEqual(full.authoring.componentTypes['spherical-lens'].nullableParameters, ['frontRadius', 'backRadius']);
  assert.equal(Object.hasOwn(full.authoring.componentTypes['spherical-lens'], 'schemaVariants'), false);
  assert.ok(full.authoring.componentTypes['circular-cap-dielectric'].parameters.includes('normalDeg'));
  assert.equal(Object.hasOwn(full.authoring.componentTypes['circular-cap-dielectric'], 'schemaVariants'), false);
  assert.deepEqual(full.authoring.componentTypes['point-source'].emission.mode, ['single-ray', 'directional', 'full-circle']);
  assert.equal(full.authoring.lengthParameters.includes('gradientLength'), false);
  assert.equal(full.authoring.lengthParameters.includes('capHeight'), true);

  // 3. v40 observables omit legacy-only kinds and legacy-only component types
  assert.ok(Object.hasOwn(full.observables.kinds, 'beam-splitter-interactions'));
  for (const legacyKind of ['ideal-image', 'guide-exit-counts', 'detector-ray-provenance', 'finite-hit-numerical-diagnostic']) {
    assert.equal(Object.hasOwn(full.observables.kinds, legacyKind), false);
  }
  assert.equal(full.observables.kinds['interface-interactions'].type.includes('planar-interface'), false);
  assert.equal(full.observables.kinds['interface-interactions'].type.includes('semicircular-dielectric'), false);

  // 4. focusedExplorationContext remains fully compatible on v40
  assert.equal(focused.contextProfile, 'focused-existing-components-v1');
  assert.deepEqual(focused.baseline, full.baseline);
  assert.equal(focused.responseContract.expectedIntegritySha256, v40Bundle.integritySha256);
  assert.deepEqual(focused.authoring.bounds, full.authoring.bounds);
  assert.deepEqual(Object.keys(focused.authoring.componentTypes).sort(), ['beam-splitter', 'plane-mirror', 'point-source', 'ray-detector']);
  assert.ok(Object.hasOwn(focused.observables.kinds, 'beam-splitter-interactions'));
  assert.equal(Object.hasOwn(focused.observables.kinds, 'ideal-image'), false);

  // 5. All three proposal actions (revise, structure, observe) validate cleanly; legacy upgrade rejected
  const structChecked = await prepareExplorationProposal(v40Bundle, {
    format: EXPLORATION_PROPOSAL,
    expectedIntegritySha256: full.responseContract.expectedIntegritySha256,
    intent: 'Add opaque stop B1 downstream of M1 as a hypothetical.',
    action: 'structure',
    patch: {
      format: 'opticsim-component-revision-v1',
      operations: [{
        op: 'add',
        lengthUnit: 'mm',
        component: { id: 'B1', type: 'line-blocker', parameters: { x: 45, y: 80, orientationDeg: 90, length: 30 } }
      }]
    },
    additionalObservables: [{ id: 'stop-hits', kind: 'blocker-absorptions', componentId: 'B1' }]
  });
  assert.equal(structChecked.status, 'validated-not-executed');
  assert.equal(structChecked.child.scene.physics.components.some(c => c.id === 'B1'), true);

  const observeChecked = await prepareExplorationProposal(v40Bundle, {
    format: EXPLORATION_PROPOSAL,
    expectedIntegritySha256: full.responseContract.expectedIntegritySha256,
    intent: 'Inspect signed power on D1 without physical change.',
    action: 'observe',
    additionalObservables: [{ id: 'd1-power', kind: 'detector-signed-power', componentId: 'D1' }]
  });
  assert.equal(observeChecked.child.sceneSha256, v40Bundle.sceneSha256);

  await assert.rejects(() => prepareExplorationProposal(v40Bundle, {
    format: EXPLORATION_PROPOSAL,
    expectedIntegritySha256: full.responseContract.expectedIntegritySha256,
    intent: 'Invalid v10->v11 upgrade on v40.',
    action: 'structure',
    patch: {
      format: 'opticsim-component-revision-v1',
      upgradeToSchemaVersion: 11,
      operations: [{ op: 'remove', id: 'M1' }]
    }
  }), /Only an explicitly requested finite-composition v10 to v11 extension is supported/);

  // 6. Legacy v4 and v10 explorationContext behavior remains completely intact
  const v10Bundle = await explorationBundle(read('scenes/finite-dielectric-composition.json'), null, []);
  const v10Full = await explorationContext(v10Bundle, 'Add second mirror M2');
  assert.ok(Object.hasOwn(v10Full.authoring, 'composition'));
  assert.equal(v10Full.qualifiedStructure.upgrade.fromSchemaVersion, 10);
  assert.equal(v10Full.qualifiedStructure.upgrade.toSchemaVersion, 11);
  assert.match(v10Full.responseContract.patch, /upgradeToSchemaVersion:11/);
});
