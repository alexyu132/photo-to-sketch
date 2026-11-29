import test from 'node:test';
import assert from 'node:assert/strict';
import {
  stripeCompScale, stripeSatScale,
  STRIPE_COMP_BIC, STRIPE_COMP_EYEYE, STRIPE_SAT_BIC,
} from '../src/engines/stripes.js';

test('compensation tables have the documented shape', () => {
  for (const tab of [STRIPE_COMP_BIC, STRIPE_COMP_EYEYE]) {
    assert.equal(tab.length, 4, '4 value rows');
    for (const row of tab) assert.equal(row.length, 12, '12 hue cols');
    for (const row of tab) for (const v of row) {
      assert.ok(v >= 1 && v <= 2.5, `table entry ${v} in [1, 2.5]`);
    }
  }
  assert.equal(STRIPE_SAT_BIC.length, 5, '5 saturation rows');
  for (const row of STRIPE_SAT_BIC) assert.equal(row.length, 12);
});

test('stripeCompScale is 1 for achromatic colours', () => {
  assert.equal(stripeCompScale(0, 0, 0, 'bic'), 1);
  assert.equal(stripeCompScale(255, 255, 255, 'bic'), 1);
  assert.equal(stripeCompScale(128, 128, 128, 'bic'), 1);
  assert.equal(stripeCompScale(200, 200, 200, 'eyeye'), 1);
});

test('stripeCompScale is one-sided (never darkens) and bounded', () => {
  // Sweep hues x values for both pen sets.
  for (const set of ['bic', 'eyeye']) {
    for (let h = 0; h < 360; h += 15) {
      for (const v of [60, 120, 180, 240]) {
        const r = v, g = Math.round(v * (0.4 + 0.6 * Math.abs(Math.sin(h * Math.PI / 180)))), b = Math.round(v * (0.4 + 0.6 * Math.abs(Math.cos(h * Math.PI / 180))));
        const s = stripeCompScale(r, g, b, set);
        assert.ok(s >= 1 && s <= 2.5, `${set} h=${h} v=${v} scale=${s}`);
      }
    }
  }
});

test('EYEYE compensation is >= BIC for the same colour (darker pens)', () => {
  // EYEYE pens are darker/more saturated, so the same hue needs at least
  // as much brightening. Spot-check saturated mid-tones across hues.
  let checked = 0;
  for (let h = 0; h < 360; h += 30) {
    const rad = h * Math.PI / 180;
    const r = 200, g = Math.round(60 + 140 * Math.abs(Math.sin(rad))), b = Math.round(60 + 140 * Math.abs(Math.cos(rad)));
    const sb = stripeCompScale(r, g, b, 'bic');
    const se = stripeCompScale(r, g, b, 'eyeye');
    assert.ok(se >= sb - 1e-9, `h=${h}: eyeye ${se} >= bic ${sb}`);
    checked++;
  }
  assert.ok(checked > 0);
});

test('stripeSatScale stays in its fitted range and is 1 for greys', () => {
  assert.equal(stripeSatScale(128, 128, 128), 1);
  assert.equal(stripeSatScale(0, 0, 0), 1);
  for (let h = 0; h < 360; h += 10) {
    for (const sat of [0.2, 0.5, 0.9]) {
      const mx = 220, mn = Math.round(mx * (1 - sat));
      const r = mx, g = mn + Math.round((mx - mn) * Math.abs(Math.sin(h * Math.PI / 180))), b = mn;
      const s = stripeSatScale(r, g, b);
      assert.ok(s >= 0.27 && s <= 1.3, `h=${h} sat=${sat} scale=${s}`);
    }
  }
});
