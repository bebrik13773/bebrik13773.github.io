import * as THREE from '../three.js';

// Подписи над чужими бобрами и деревнями (ДЛ-20): рисуются на холсте один раз при появлении,
// дальше это обычный спрайт, который всегда смотрит на камеру. Без document (Node-тесты) вернут null.

const FONT = '600 30px system-ui, sans-serif';
const SMALL = '600 20px system-ui, sans-serif';

function canvasTexture(w, h, draw) {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    draw(ctx, w, h);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
}

function roundRect(ctx, x, y, w, h, r) {
    const k = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + k, y);
    ctx.arcTo(x + w, y, x + w, y + h, k);
    ctx.arcTo(x + w, y + h, x, y + h, k);
    ctx.arcTo(x, y + h, x, y, k);
    ctx.arcTo(x, y, x + w, y, k);
    ctx.closePath();
}

function truncate(text, max) {
    const s = String(text || '');
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function labelTexture(text, sub, { width = 320, height = 84, bg = 'rgba(14,31,21,0.78)', accent = '#f2d27a' } = {}) {
    return canvasTexture(width, height, (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        roundRect(ctx, 2, 2, w - 4, h - 4, 18);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#fff8e7';
        ctx.font = FONT;
        const name = truncate(text, 18);
        ctx.fillText(name, w / 2, sub ? h * 0.38 : h / 2, w - 24);
        if (sub) {
            ctx.fillStyle = accent;
            ctx.font = SMALL;
            ctx.fillText(truncate(sub, 24), w / 2, h * 0.72, w - 24);
        }
    });
}

/** Спрайт с именем игрока и уровнем: { sprite, dispose } или null без canvas. */
export function createNameLabel(name, level, options = {}) {
    const sub = options.sub !== undefined ? options.sub : `уровень ${level}`;
    const tex = labelTexture(name, sub, options);
    if (!tex) return null;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false });
    const sprite = new THREE.Sprite(mat);
    const w = options.worldWidth || 3.2;
    sprite.scale.set(w, w * (options.height || 84) / (options.width || 320), 1);
    sprite.center.set(0.5, 0);
    sprite.renderOrder = 4;
    return {
        sprite,
        setOpacity(v) { mat.opacity = Math.max(0, Math.min(1, v)); },
        dispose() { mat.dispose(); tex.dispose(); },
    };
}

/** Спрайт-эмоция над головой: отдельная текстура у каждого показа, чтобы менять прозрачность независимо. */
export function createEmoteLabel(emoji) {
    const tex = canvasTexture(160, 160, (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, 66, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,250,232,0.94)';
        ctx.fill();
        ctx.lineWidth = 6;
        ctx.strokeStyle = 'rgba(70,46,24,0.75)';
        ctx.stroke();
        ctx.font = '700 92px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(emoji, w / 2, h / 2 + 5);
    });
    if (!tex) return null;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.95, 0.95, 1);
    sprite.renderOrder = 5;
    return {
        sprite,
        setOpacity(v) { mat.opacity = Math.max(0, Math.min(1, v)); },
        dispose() { mat.dispose(); tex.dispose(); },
    };
}
