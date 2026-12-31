// Run from the repository root with Node, Playwright Chromium and cwebp.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const source = name => readFileSync(new URL(name, import.meta.url)).toString('base64');
const browser = await chromium.launch();
const tmp = mkdtempSync(join(tmpdir(), 'sky-stone-'));
try {
  const page = await browser.newPage();
  const images = await page.evaluate(async ([stone, arch]) => {
    const sheet = new Image(), bridge = new Image();
    sheet.src = 'data:image/png;base64,' + stone;
    bridge.src = 'data:image/webp;base64,' + arch;
    await Promise.all([sheet.decode(), bridge.decode()]);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const result = {};
    const save = name => { result[name] = canvas.toDataURL().split(',')[1]; };
    const cut = i => [Math.round(i%4 * sheet.width/4)+4, Math.round(Math.floor(i/4) * sheet.height/4)+4, 305, 305];
    const materials = ['roots','sandstone','chalk','reeds','basalt','bench','masonry','ice','arch'];
    for (const [i, name] of materials.entries()) {
      // Four cells span 160 × 80 world units. Mirror the plane, not the lighting.
      const w = 160, h = name === 'arch' ? 260 : 170;
      canvas.width = 4*w;
      canvas.height = 2*(h+w/2);
      for (const side of [-1,1]) {
        ctx.save();
        ctx.scale(2,2);
        ctx.translate(side < 0 ? 0 : w, side < 0 ? 0 : w/2);
        ctx.transform(1,-side/2,0,1,0,0);
        ctx.beginPath();
        ctx.rect(0,0,w,h);
        ctx.clip();
        if (name === 'arch') ctx.drawImage(bridge,0,0,w,h);
        else ctx.drawImage(sheet,...cut(i),0,0,w,h);
        ctx.globalCompositeOperation = 'source-atop';
        const shadow = ctx.createLinearGradient(0,0,0,h);
        shadow.addColorStop(0,'#201b1b99');
        shadow.addColorStop(.12,side > 0 ? '#211e20a8' : '#493a311a');
        shadow.addColorStop(1,'#484447c0');
        ctx.fillStyle = shadow;
        ctx.fillRect(0,0,w,h);
        ctx.globalCompositeOperation = 'destination-in';
        const fog = ctx.createLinearGradient(0,h*.4,0,h);
        fog.addColorStop(0,'white');
        fog.addColorStop(1,'transparent');
        ctx.fillStyle = fog;
        ctx.fillRect(0,0,w,h);
        ctx.restore();
      }
      save(name);
    }
    canvas.width = 4*288;
    canvas.height = 2*288;
    for (let i = 0; i < 8; i++)
      ctx.drawImage(sheet, ...cut(i+8), (i%4)*288, Math.floor(i/4)*288, 288, 288);
    save('materials');
    return result;
  }, [source('materials.png'), source('arch-source.webp')]);
  for (const [name, png] of Object.entries(images)) {
    const path = join(tmp, name+'.png');
    writeFileSync(path, Buffer.from(png, 'base64'));
    try {
      execFileSync('cwebp', ['-quiet','-m','6','-q','84',path,'-o','src/phaser/sky/'+name+'.webp']);
    } finally {
      unlinkSync(path);
    }
  }
} finally {
  await browser.close();
  rmdirSync(tmp);
}
