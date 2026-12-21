import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ID_CARD_MM,
  MM_TO_PT,
  NO_PHOTO_EDIT,
  PHOTO_CROP_MAX,
  idCardLayout,
  isPhotoEditNeutral,
  photoEditGeometry,
  turnPhotoEdit,
  type PhotoEdit,
} from '../../services/photoEditMath.ts';

const edit: PhotoEdit = { rotation: 0, crop: { top: 1, right: 2, bottom: 3, left: 4 }, filter: 'document' };

test('a quarter turn takes the crop with it, and four turns come back', () => {
  const right = turnPhotoEdit(edit, 'right');
  assert.equal(right.rotation, 90);
  assert.deepEqual(right.crop, { top: 4, right: 1, bottom: 2, left: 3 });
  assert.deepEqual(turnPhotoEdit(right, 'left'), edit);
  let turned = edit;
  for (let index = 0; index < 4; index += 1) turned = turnPhotoEdit(turned, 'right');
  assert.deepEqual(turned, edit);
  assert.equal(turnPhotoEdit(edit, 'left').rotation, 270);
});

test('the kept part of a turned photo is measured on the turned photo', () => {
  const geometry = photoEditGeometry(4000, 3000, { rotation: 90, crop: { top: 10, right: 0, bottom: 0, left: 50 }, filter: 'original' });
  assert.equal(geometry.turnedWidth, 3000);
  assert.equal(geometry.turnedHeight, 4000);
  // Left is clamped to the limit: a tenth of the photo always stays.
  assert.deepEqual(geometry.crop, { x: Math.floor(3000 * PHOTO_CROP_MAX / 100), y: 400, width: 3000 - Math.floor(3000 * PHOTO_CROP_MAX / 100), height: 3600 });
});

test('no edit is neutral', () => {
  assert.ok(isPhotoEditNeutral(NO_PHOTO_EDIT));
  assert.ok(isPhotoEditNeutral(undefined));
  assert.ok(!isPhotoEditNeutral(edit));
});

test('ID card: both sides at real ID-1 size, on the page, one above the other', () => {
  for (const paper of ['a4', 'letter'] as const) {
    const { page, front, back } = idCardLayout(paper);
    for (const side of [front, back]) {
      assert.ok(Math.abs(side.width - ID_CARD_MM.width * MM_TO_PT) < 0.01);
      assert.ok(Math.abs(side.height - ID_CARD_MM.height * MM_TO_PT) < 0.01);
      assert.ok(side.x > 0 && side.y > 0 && side.x + side.width < page.width && side.y + side.height < page.height);
    }
    assert.ok(back.y + back.height < front.y, 'the back sits below the front with a gap');
    assert.ok(Math.abs(front.x + front.width / 2 - page.width / 2) < 0.01, 'centred');
  }
  assert.ok(Math.abs(idCardLayout('a4').front.width - 242.65) < 0.01);
});
