import fs from 'node:fs/promises';
import path from 'node:path';
import { runMediaTask, withTempDir } from './media.js';
import { runProcess } from './process.js';

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf'
];

async function findFont() {
  for (const candidate of FONT_CANDIDATES) {
    try { await fs.access(candidate); return candidate; } catch {}
  }
  return '';
}

function filterText(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%')
    .replace(/\n/g, ' ')
    .slice(0, 120);
}

function drawText({ text, x, y, size, color = 'white', font = '' }) {
  const fontPart = font ? `fontfile='${filterText(font)}':` : '';
  return `drawtext=${fontPart}text='${filterText(text)}':x=${x}:y=${y}:fontsize=${size}:fontcolor=${color}:borderw=3:bordercolor=black@0.75`;
}

export async function renderTicTacToeImage({ baseImage, board = [], title = 'JOGO DA VELHA', footer = '' }) {
  if (!baseImage) throw new Error('A foto do jogo da velha não foi encontrada.');
  return runMediaTask(() => withTempDir(async (directory) => {
    const output = path.join(directory, 'jogo-da-velha.jpg');
    const filterFile = path.join(directory, 'board.filter');
    const font = await findFont();
    const filters = [
      'scale=900:900:force_original_aspect_ratio=increase:flags=fast_bilinear',
      'crop=900:900',
      'eq=brightness=-0.12:saturation=0.92',
      'drawbox=x=0:y=0:w=900:h=900:color=black@0.18:t=fill',
      'drawbox=x=105:y=145:w=690:h=690:color=black@0.58:t=fill',
      'drawbox=x=105:y=145:w=690:h=690:color=white@0.92:t=8',
      'drawbox=x=335:y=145:w=8:h=690:color=white@0.92:t=fill',
      'drawbox=x=565:y=145:w=8:h=690:color=white@0.92:t=fill',
      'drawbox=x=105:y=375:w=690:h=8:color=white@0.92:t=fill',
      'drawbox=x=105:y=605:w=690:h=8:color=white@0.92:t=fill',
      drawText({ text: title, x: '(w-text_w)/2', y: 44, size: 58, color: '#ffd6e9', font })
    ];

    for (let index = 0; index < 9; index += 1) {
      const row = Math.floor(index / 3);
      const column = index % 3;
      const raw = String(board[index] || '');
      const cell = raw.includes('❌') || raw.toUpperCase() === 'X'
        ? 'X'
        : raw.includes('⭕') || raw.toUpperCase() === 'O'
          ? 'O'
          : String(index + 1);
      const occupied = cell === 'X' || cell === 'O';
      const size = occupied ? 142 : 78;
      const color = cell === 'X' ? '#ff7aa9' : cell === 'O' ? '#8fd7ff' : '#ffffff';
      const centerX = 105 + column * 230 + 115;
      const centerY = 145 + row * 230 + 115;
      filters.push(drawText({
        text: cell,
        x: `${centerX}-text_w/2`,
        y: `${centerY}-text_h/2-8`,
        size,
        color,
        font
      }));
    }

    if (footer) filters.push(drawText({ text: footer, x: '(w-text_w)/2', y: 852, size: 30, color: 'white', font }));
    await fs.writeFile(filterFile, filters.join(',\n'), 'utf8');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', baseImage,
      '-filter_script:v', filterFile,
      '-frames:v', '1',
      '-q:v', '3',
      output
    ], { timeoutMs: 45_000, maxOutputBytes: 512 * 1024 });
    const image = await fs.readFile(output);
    if (image.length < 1024) throw new Error('Não consegui desenhar o tabuleiro na foto.');
    return image;
  }));
}
