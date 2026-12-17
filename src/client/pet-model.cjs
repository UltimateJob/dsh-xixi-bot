"use strict";

const PET_COLUMNS = 8;
const PET_ROWS = 4;
// One spritesheet cell, in source pixels. The circular avatar shows a square
// crop of that cell, so the cell size and the crop travel together.
const PET_CELL_WIDTH = 192;
const PET_CELL_HEIGHT = 208;
// Square window inside one cell that frames the head and shoulders: the
// circular avatar shows exactly this window.
const PET_AVATAR_CROP = Object.freeze({ size: 104, x: 40, y: 36 });
// The avatar used to be draggable and stored its position here. It is fixed
// now; the key only remains so the stale entry can be removed once.
const LEGACY_PET_POSITION_KEY = "dsh-xixi-bot:xixi-pet-position:v1";

// Rows in assets/xixi/pet.webp, in the order the sheet was extracted:
// idle, failed, waiting, running. Frame counts match the source tracks.
const PET_TRACKS = Object.freeze({
  ready: Object.freeze({
    row: 0,
    frames: 6,
    durations: Object.freeze([400, 400, 500, 400, 400, 500]),
  }),
  error: Object.freeze({
    row: 1,
    frames: 8,
    durations: Object.freeze([450, 450, 450, 500, 550, 600, 450, 450]),
  }),
  loading: Object.freeze({
    row: 2,
    frames: 6,
    durations: Object.freeze([450, 450, 500, 450, 450, 500]),
  }),
  working: Object.freeze({
    row: 3,
    frames: 6,
    durations: Object.freeze([250, 250, 250, 250, 250, 250]),
  }),
});
const FALLBACK_TRACK = PET_TRACKS.ready;

function trackForStatus(status) {
  return Object.hasOwn(PET_TRACKS, status) ? PET_TRACKS[status] : FALLBACK_TRACK;
}

module.exports = {
  LEGACY_PET_POSITION_KEY,
  PET_AVATAR_CROP,
  PET_CELL_HEIGHT,
  PET_CELL_WIDTH,
  PET_COLUMNS,
  PET_ROWS,
  PET_TRACKS,
  trackForStatus,
};
