import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  LEGACY_PET_POSITION_KEY,
  PET_AVATAR_CROP,
  PET_CELL_HEIGHT,
  PET_CELL_WIDTH,
  PET_COLUMNS,
  PET_ROWS,
  PET_TRACKS,
  trackForStatus,
} = require("../src/client/pet-model.cjs");

test("pet tracks match the four-row spritesheet and its frame counts", () => {
  assert.equal(PET_COLUMNS, 8);
  assert.equal(PET_ROWS, 4);
  assert.equal(PET_CELL_WIDTH, 192);
  assert.equal(PET_CELL_HEIGHT, 208);
  assert.deepEqual({ ...PET_AVATAR_CROP }, { size: 104, x: 40, y: 36 });
  // The square crop must sit inside one cell.
  assert.ok(PET_AVATAR_CROP.x + PET_AVATAR_CROP.size <= PET_CELL_WIDTH);
  assert.ok(PET_AVATAR_CROP.y + PET_AVATAR_CROP.size <= PET_CELL_HEIGHT);

  assert.deepEqual(Object.keys(PET_TRACKS).sort(), ["error", "loading", "ready", "working"]);
  assert.deepEqual([PET_TRACKS.ready.row, PET_TRACKS.error.row, PET_TRACKS.loading.row, PET_TRACKS.working.row], [0, 1, 2, 3]);
  for (const track of Object.values(PET_TRACKS)) {
    assert.ok(track.row >= 0 && track.row < PET_ROWS);
    assert.ok(track.frames >= 1 && track.frames <= PET_COLUMNS);
    assert.equal(track.durations.length, track.frames);
    assert.ok(track.durations.every((duration) => Number.isFinite(duration) && duration > 0));
  }

  assert.equal(trackForStatus("working"), PET_TRACKS.working);
  assert.equal(trackForStatus("error"), PET_TRACKS.error);
  // Anything else, including inherited property names, plays the ready track.
  assert.equal(trackForStatus("ready"), PET_TRACKS.ready);
  assert.equal(trackForStatus("unknown"), PET_TRACKS.ready);
  assert.equal(trackForStatus("constructor"), PET_TRACKS.ready);
  assert.equal(trackForStatus(undefined), PET_TRACKS.ready);
});

test("the model no longer stores a position; only the legacy key remains for cleanup", () => {
  assert.equal(LEGACY_PET_POSITION_KEY, "dsh-xixi-bot:xixi-pet-position:v1");
  assert.deepEqual(
    Object.keys(require("../src/client/pet-model.cjs")).sort(),
    ["LEGACY_PET_POSITION_KEY", "PET_AVATAR_CROP", "PET_CELL_HEIGHT", "PET_CELL_WIDTH", "PET_COLUMNS", "PET_ROWS", "PET_TRACKS", "trackForStatus"],
  );
});
