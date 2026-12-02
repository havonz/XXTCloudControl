const apps = [
  ['Safari', '🧭', '#e7f8ff'],
  ['Photos', '🌼', '#fff6de'],
  ['Notes', '📝', '#ffeb99'],
  ['Maps', '🗺️', '#d4f4d7'],
  ['Music', '♫', '#fa637d'],
  ['Clock', '◷', '#263650'],
  ['Files', '📁', '#e0eeff'],
  ['XXTouch', '✦', '#3c85bb'],
  ['Weather', '🌤️', '#b8deff'],
  ['Camera', '📷', '#dbe0ed'],
  ['Books', '📖', '#ffca86'],
  ['Studio', '◈', '#6a7ef1'],
];
const screens = new Map<string, DeviceScreen>();

export class DeviceScreen {
  page = 0;
  app = -1;
  offset = 0;
  locked = false;
  clipboard = '';
  private start?: { x: number; y: number };
  private last?: { x: number; y: number };
  readonly listeners = new Set<() => void>();
  constructor(readonly id: string) {}

  touch(action: string, x?: number, y?: number) {
    const point = typeof x === 'number' && typeof y === 'number' ? { x, y } : this.last;
    if (!point) return;
    this.last = point;
    if (action === 'down') this.start = point;
    if (action === 'up' && this.start) {
      const dx = point.x - this.start.x,
        dy = point.y - this.start.y;
      if (this.locked) this.locked = false;
      else if (this.app >= 0 && this.start.y > 0.87 && dy < -0.1) this.app = -1;
      else if (this.app >= 0) this.offset++;
      else if (Math.abs(dx) > 0.09) this.page = dx < 0 ? 1 : 0;
      else {
        const col = Math.floor(point.x * 4),
          row = Math.floor((point.y * 600 - 164) / 77);
        const index = this.page * 8 + row * 4 + col;
        if (row >= 0 && row < 2 && col >= 0 && col < 4 && index < apps.length) {
          this.app = index;
          this.offset = 0;
        } else if (point.y > 0.82 && point.y < 0.96) this.app = Math.min(col, 3);
      }
      this.start = undefined;
    }
    this.changed();
  }

  key(key: string, action = 'press') {
    if (action === 'down') return;
    key = key.toLowerCase();
    if (key.includes('home')) {
      this.app = -1;
      this.page = 0;
      this.locked = false;
    }
    if (key === 'lock') this.locked = !this.locked;
    this.changed();
  }

  changed() {
    for (const repaint of this.listeners) repaint();
  }

  draw(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d')!;
    const w = 320,
      h = 600;
    ctx.save();
    ctx.scale(canvas.width / w, canvas.height / h);
    const rounded = (
      x: number,
      y: number,
      width: number,
      height: number,
      radius: number,
      color: string,
    ) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x, y, width, height, radius);
      ctx.fill();
    };
    const text = (
      value: string,
      x: number,
      y: number,
      size: number,
      color = '#fff',
      weight = 500,
      align: CanvasTextAlign = 'left',
    ) => {
      ctx.font = weight + ' ' + size + 'px system-ui, sans-serif';
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.fillText(value, x, y);
    };
    const hue = 185 + ((Number(this.id.slice(-2)) * 17) % 85);
    const sky = ctx.createLinearGradient(0, 0, w, h);
    sky.addColorStop(0, 'hsl(' + hue + ' 65% 65%)');
    sky.addColorStop(1, 'hsl(' + (hue + 32) + ' 51% 23%)');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(-20, 310 + i * 44);
      ctx.bezierCurveTo(120, 190 + i * 54, 200, 420 + i * 42, 350, 215 + i * 52);
      ctx.lineTo(350, h);
      ctx.lineTo(-20, h);
      ctx.closePath();
      ctx.fillStyle = 'hsla(' + (hue + i * 8) + ' 51% ' + (46 - i * 5) + '% / .8)';
      ctx.fill();
    }
    if (this.app >= 0 && !this.locked) {
      const [name, icon, color] = apps[this.app];
      ctx.fillStyle = '#f4f6fa';
      ctx.fillRect(0, 0, w, h);
      rounded(14, 72, 292, 136, 18, color);
      text(icon, 160, 145, 44, '#243650', 700, 'center');
      text(name, 24, 246, 30, '#192738', 720);
      for (let row = 0; row < 4; row++) {
        rounded(14, 270 + row * 61, 292, 54, 12, '#fff');
        rounded(26, 282 + row * 61, 29, 29, 8, color);
        text(
          name + '  ' + String(row + this.offset + 1).padStart(2, '0'),
          68,
          302 + row * 61,
          14,
          '#33445a',
        );
        text('›', 284, 303 + row * 61, 18, '#8090a0');
      }
    } else {
      const now = new Date();
      text(
        now.toLocaleTimeString(document.documentElement.lang, {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }),
        160,
        104,
        50,
        '#fff',
        530,
        'center',
      );
      text(
        now.toLocaleDateString(document.documentElement.lang, {
          weekday: 'long',
          month: 'long',
          day: 'numeric',
        }),
        160,
        133,
        14,
        '#fff',
        500,
        'center',
      );
      if (!this.locked) {
        const tile = (index: number, x: number, y: number, caption: boolean) => {
          const [name, icon, color] = apps[index];
          rounded(x - 23, y, 46, 46, 12, color);
          text(icon, x, y + 32, 27, '#fff', 600, 'center');
          if (caption) text(name, x, y + 62, 10, '#fff', 520, 'center');
        };
        for (let i = this.page * 8; i < Math.min(apps.length, this.page * 8 + 8); i++) {
          tile(i, 40 + (i % 4) * 80, 170 + Math.floor((i % 8) / 4) * 77, true);
        }
        for (let i = 0; i < 2; i++)
          rounded(148 + i * 13, 481, 6, 6, 3, i === this.page ? '#fff' : '#ffffff66');
        rounded(9, 501, 302, 65, 20, '#ffffff44');
        for (let i = 0; i < 4; i++) tile(i, 44 + i * 77, 510, false);
      }
    }
    const ink = this.app >= 0 && !this.locked ? '#203047' : '#fff';
    text(
      new Date().toLocaleTimeString(document.documentElement.lang, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }),
      18,
      24,
      12,
      ink,
      650,
    );
    text('▴  ▰', 299, 24, 13, ink, 650, 'right');
    rounded(121, 8, 78, 17, 9, '#17212b');
    rounded(117, 586, 86, 4, 2, ink);
    ctx.restore();
  }
}

export function screenFor(id: string) {
  if (!screens.has(id)) screens.set(id, new DeviceScreen(id));
  return screens.get(id)!;
}
