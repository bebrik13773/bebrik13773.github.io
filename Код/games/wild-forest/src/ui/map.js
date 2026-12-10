import { S } from './strings.ru.js';
import { createVillageBook, distanceM } from '../shared/presence.js';

// Карта мира (ДЛ-20): своя позиция, своя деревня и чужие деревни, которые уже встречались.
// Экран рисуется на canvas 2D, поэтому не зависит от 3D-качества и стоит почти ничего.
const NEAR_LIMIT_M = 5000;

function localStorageSafe() {
    try {
        if (typeof localStorage === 'undefined') return null;
        localStorage.getItem('wf.map.probe');
        return localStorage;
    } catch (e) { return null; }
}

function niceStep(span) {
    const raw = span / 6;
    for (const s of [20, 50, 100, 200, 500, 1000, 2000]) if (raw <= s) return s;
    return 5000;
}

function shortName(name, max = 14) {
    const s = String(name || '');
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function createMapUi({
    getPos = () => ({ x: 0, z: 0 }),
    getYaw = () => 0,
    getVillage = () => null,
    storage = localStorageSafe(),
    book = createVillageBook({ storage }),
    onOpen = () => {},
    onClose = () => {},
} = {}) {
    const sheet = document.createElement('section');
    sheet.className = 'wf-sheet wf-map-sheet';
    sheet.id = 'wfMap';
    sheet.setAttribute('aria-hidden', 'true');
    sheet.innerHTML = [
        '<div class="wf-sheet-box wf-map-box" role="dialog" aria-modal="true" aria-label="' + S.map.title + '">',
        '<div class="wf-sheet-head"><h2>' + S.map.title + '</h2><button type="button" class="wf-iconbtn" data-role="close" aria-label="' + S.map.close + '">✕</button></div>',
        '<canvas class="wf-map-canvas" data-role="canvas"></canvas>',
        '<p class="wf-map-legend" data-role="legend"></p>',
        '<p class="wf-map-empty" data-role="empty">' + S.map.empty + '</p>',
        '</div>',
    ].join('');
    document.body.appendChild(sheet);

    const canvas = sheet.querySelector('[data-role="canvas"]');
    const legend = sheet.querySelector('[data-role="legend"]');
    const empty = sheet.querySelector('[data-role="empty"]');
    let open = false;
    let timer = 0;
    let drawn = 0;
    let last = { known: 0, nearest: null };

    function close() {
        if (!open) return;
        open = false;
        sheet.classList.remove('is-open');
        sheet.setAttribute('aria-hidden', 'true');
        if (timer) { clearInterval(timer); timer = 0; }
        if (document.documentElement.dataset.wfModal === 'map') delete document.documentElement.dataset.wfModal;
        onClose();
    }

    function points() {
        const self = getPos();
        const own = getVillage();
        const list = book.list()
            .filter((v) => distanceM(self, v) <= NEAR_LIMIT_M)
            .sort((a, b) => distanceM(self, a) - distanceM(self, b))
            .slice(0, 24)
            .map((v) => ({ kind: 'village', ...v, distance: distanceM(self, v) }));
        const all = [{ kind: 'self', x: Number(self.x) || 0, z: Number(self.z) || 0 }];
        if (own && Number.isFinite(Number(own.x)) && Number.isFinite(Number(own.z))) {
            all.push({ kind: 'own', x: Number(own.x), z: Number(own.z), name: own.name || S.map.ownVillage });
        }
        all.push(...list);
        return { self, own, villages: list, all };
    }

    function draw() {
        if (!open) return;
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(240, Math.round(rect.width || 320));
        const h = Math.max(220, Math.round(rect.height || 320));
        const dpr = Math.min(2, Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(12, 24, 16, 0.92)';
        ctx.fillRect(0, 0, w, h);

        const { self, own, villages, all } = points();
        let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
        for (const p of all) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
        if (!Number.isFinite(minX)) { minX = maxX = self.x = Number(self.x) || 0; minZ = maxZ = self.z = Number(self.z) || 0; }
        const span = Math.max(240, maxX - minX, maxZ - minZ) * 1.18;
        const scale = Math.min(w, h) / span;
        const cx = (minX + maxX) / 2;
        const cz = (minZ + maxZ) / 2;
        const sx = (x) => w / 2 + (x - cx) * scale;
        const sy = (z) => h / 2 + (z - cz) * scale;

        // Сетка с шагом, который читается на телефоне.
        const step = niceStep(span);
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        const gx0 = Math.floor((cx - (w / 2) / scale) / step) * step;
        for (let x = gx0; x <= cx + (w / 2) / scale; x += step) {
            const px = Math.round(sx(x)) + 0.5;
            ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
        }
        const gz0 = Math.floor((cz - (h / 2) / scale) / step) * step;
        for (let z = gz0; z <= cz + (h / 2) / scale; z += step) {
            const py = Math.round(sy(z)) + 0.5;
            ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(w, py); ctx.stroke();
        }

        // Круг «деревни видны в радиусе 500 м» вокруг игрока.
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = 'rgba(242,210,122,0.4)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(sx(self.x), sy(self.z), 500 * scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Своя деревня: домик.
        if (own) {
            const x = sx(own.x); const y = sy(own.z);
            ctx.fillStyle = '#f2d27a';
            ctx.strokeStyle = 'rgba(30,20,8,0.9)';
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(x, y - 12); ctx.lineTo(x + 10, y - 2); ctx.lineTo(x - 10, y - 2); ctx.closePath(); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#e8d8b0'; ctx.fillRect(x - 7, y - 2, 14, 10); ctx.strokeRect(x - 7, y - 2, 14, 10);
            ctx.fillStyle = '#fff8e7'; ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center';
            ctx.fillText(shortName(own.name || S.map.ownVillage, 16), x, y + 22);
        }

        // Чужие деревни: круг с уровнем, имя рядом.
        for (const v of villages) {
            const x = sx(v.x); const y = sy(v.z);
            ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2);
            ctx.fillStyle = '#8ccf72'; ctx.fill();
            ctx.strokeStyle = 'rgba(20,40,24,0.95)'; ctx.lineWidth = 2; ctx.stroke();
            ctx.fillStyle = '#142a1a'; ctx.font = '700 10px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(String(v.level), x, y + 0.5);
            ctx.fillStyle = 'rgba(255,248,231,0.9)'; ctx.font = '500 10px system-ui, sans-serif'; ctx.textBaseline = 'top';
            ctx.fillText(shortName(v.name), x, y + 12);
        }

        // Игрок: стрелка по направлению взгляда.
        const px = sx(self.x); const py = sy(self.z);
        const yaw = Number(getYaw()) || 0;
        const angle = Math.atan2(Math.cos(yaw), Math.sin(yaw));
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(angle);
        ctx.beginPath(); ctx.moveTo(10, 0); ctx.lineTo(-6, 6); ctx.lineTo(-3, 0); ctx.lineTo(-6, -6); ctx.closePath();
        ctx.fillStyle = '#6fc7ff'; ctx.fill();
        ctx.strokeStyle = 'rgba(8,20,32,0.95)'; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore();

        empty.hidden = villages.length > 0;
        const nearest = villages.length ? Math.round(villages[0].distance) : null;
        legend.textContent = S.map.legend(villages.length, step, nearest);
        drawn += 1;
        last = { known: book.list().length, nearest };
    }

    function openMap() {
        if (open) { draw(); return; }
        open = true;
        sheet.classList.add('is-open');
        sheet.setAttribute('aria-hidden', 'false');
        document.documentElement.dataset.wfModal = 'map';
        draw();
        timer = setInterval(draw, 1000);
        onOpen();
    }

    sheet.addEventListener('click', (event) => {
        if (event.target === sheet) close();
        else if (event.target.closest('[data-role="close"]')) close();
    });
    const onResize = () => { if (open) draw(); };
    if (typeof window !== 'undefined') window.addEventListener('resize', onResize);

    return {
        open: openMap,
        close,
        toggle() { if (open) close(); else openMap(); },
        get isOpen() { return open; },
        learn(list, at) { return book.learn(list, at); },
        book,
        draw,
        info() {
            const p = points();
            return { open, known: book.list().length, drawn, nearest: last.nearest, villages: p.villages.length, scale: null };
        },
        dispose() {
            close();
            if (typeof window !== 'undefined') window.removeEventListener('resize', onResize);
            sheet.remove();
        },
    };
}
