import { test } from "node:test";
import assert from "node:assert/strict";
import { insertArtists } from "./savedPrompts";

test("artists go at the front of the prompt, or where __artists__ is", () => {
  assert.equal(insertArtists("1girl, smile", "artist:a, 1.2::artist:b::"), "artist:a, 1.2::artist:b::, 1girl, smile");
  assert.equal(insertArtists("1girl, smile", "{{style block}}, artist:x"), "{{style block}}, artist:x, 1girl, smile");
  assert.equal(insertArtists(", 1girl", "artist:a"), "artist:a, 1girl");
  assert.equal(insertArtists("", "artist:a"), "artist:a");
  assert.equal(insertArtists("1girl", ""), "1girl");
  assert.equal(insertArtists("1girl, __artists__, smile", "artist:a"), "1girl, artist:a, smile");
});
