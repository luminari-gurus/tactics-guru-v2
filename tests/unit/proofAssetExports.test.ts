import { readdirSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROOF_ART, PROOF_ASSETS, PROOF_AUDIO, PROOF_COLD_ASSET_BUDGET_BYTES, PROOF_EXPORT, PROOF_IMAGES } from '../../src/diagnostics/proofAssets';
import { TILE_WIDTH } from '../../src/geometry/iso';

// Image and audio extensions on the release allowlist (restart plan §5.1, tech design §7.2).
const RELEASE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.mp3', '.ogg', '.wav'];

/** `public/` is copied into `dist/` unhashed, so a manifest URL is the path under it. */
function publicFile(url: string): Buffer { return readFileSync(`public${url}`); }

/** Pixel size from a PNG IHDR or a WebP `VP8 `, `VP8L` or `VP8X` header, without decoding. */
function imageSize(file: Buffer): { width: number; height: number } {
  if (file.toString('latin1', 1, 4) === 'PNG') return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
  if (file.toString('latin1', 0, 4) !== 'RIFF' || file.toString('latin1', 8, 12) !== 'WEBP') throw new Error('Not a PNG or WebP file');
  const chunk = file.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') { const bits = file.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }; }
  if (chunk === 'VP8X') return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 };
  throw new Error(`Unknown WebP chunk ${chunk}`);
}

/** L4 is a transfer budget (#20 note §6): about 300 bytes of response headers per request, plus the DOM portrait's
 *  re-request of its URL (a 300-byte cache hit), as measured in the #35 note §8. */
const WIRE_OVERHEAD_BYTES = 300 * (PROOF_ASSETS.length + 1);
const image = (key: string) => PROOF_IMAGES.find(asset => asset.key === key)!;
const exportSize = (logicalPx: number, densityCap: number) => Math.ceil(logicalPx * PROOF_EXPORT.maxBoardZoom * densityCap);

describe('proof asset exports (#35, restart plan §5.1)', () => {
  it('ships only release-allowlisted formats', () => {
    for (const asset of PROOF_ASSETS) expect(RELEASE_EXTENSIONS, asset.url).toContain(extname(asset.url));
  });

  it('ships only the played unlock tone and its codec probe for diagnostics', () => {
    const audio = readdirSync('public/proof').filter(name => /\.(mp3|ogg|wav)$/i.test(name));
    expect(audio.map(name => '/proof/' + name).sort()).toEqual(PROOF_AUDIO.map(asset => asset.url).sort());
    for (const asset of PROOF_AUDIO) expect(publicFile(asset.url).length).toBeGreaterThan(0);
  });

  it('exports the tree at its largest drawn size × maximum board zoom × canvas density cap', () => {
    expect(imageSize(publicFile(image('tree').url))).toEqual({
      width: exportSize(PROOF_ART.tree.width, PROOF_EXPORT.canvasDensityCap),
      height: exportSize(PROOF_ART.tree.height, PROOF_EXPORT.canvasDensityCap),
    });
  });

  it('exports the DOM portrait at its CSS size × DOM density cap', () => {
    const side = PROOF_EXPORT.portraitCssPx * PROOF_EXPORT.domDensityCap;
    expect(imageSize(publicFile(image('fighter-portrait').url))).toEqual({ width: side, height: side });
  });

  it('exports the grass test fixture at its drawn square side × maximum board zoom × canvas density cap', () => {
    // BoardRenderer draws the square material rotated 45° and squashed to the tile diamond: side = (TILE_WIDTH + 2 × bleed) / √2.
    // The file is not in PROOF_ASSETS (tiles use the runtime terrain textures); tests/grass-surface.spec.ts fetches it.
    const side = exportSize((TILE_WIDTH + 2 * PROOF_ART.grass.horizontalBleed) / Math.SQRT2, PROOF_EXPORT.canvasDensityCap);
    expect(imageSize(publicFile('/proof/grass-material-v1-348.png'))).toEqual({ width: side, height: side });
  });

  it('keeps every file the scene requests on a cold load within the #20 L4 budget on the wire', () => {
    const files = PROOF_ASSETS.map(asset => ({ url: asset.url, bytes: publicFile(asset.url).length }));
    const total = files.reduce((sum, file) => sum + file.bytes, 0) + WIRE_OVERHEAD_BYTES;
    expect(total, JSON.stringify({ WIRE_OVERHEAD_BYTES, files })).toBeLessThanOrEqual(PROOF_COLD_ASSET_BUDGET_BYTES);
  });
});
