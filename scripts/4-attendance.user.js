// ==UserScript==
// @name         케덕 4. 출석 도우미
// @namespace    caveduck-manager
// @version      1.0
// @description  화면에 있는 케덕의 실제 출석/보상 버튼을 찾아서 눌러줍니다. 오늘 했는지 여부와 최근 기록을 달력으로 보여줍니다. API를 직접 찌르지 않고 사이트의 원래 흐름만 탑니다.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const LOG_KEY = 'cda_log';     // ["2026-07-30", ...]
    const CFG_KEY = 'cda_cfg';

    let log = GM_getValue(LOG_KEY, []);
    let cfg = { autoClick: false, notify: true, ...GM_getValue(CFG_KEY, {}) };

    // 출석/보상으로 보이는 버튼 후보를 텍스트로 찾는다.
    // 케덕의 출석 엔드포인트는 공개된 게 없어서, 아무 주소나 POST로 찌르는 대신
    // 화면에 있는 진짜 버튼을 누른다. 사이트 입장에서는 사용자가 누른 것과 동일하다.
    const KEYWORDS = ['출석체크', '출석 체크', '출석하기', '출석', '데일리', '일일 보상', '보상 받기', '받기', '수령'];

    const today = () => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    /* ===================== 공용 런처 독 ===================== */
    const CD_SLOT = 4;

    function cdDock() {
        let dock = document.getElementById('cd-dock');
        if (dock) return dock;
        dock = document.createElement('div');
        dock.id = 'cd-dock';
        let top = 28;
        try { const s = JSON.parse(localStorage.getItem('cd_dock_pos') || 'null'); if (s && s.top) top = s.top; } catch (e) {}
        dock.style.cssText = 'position:fixed; right:0; top:' + top + '%; z-index:2147483600;' +
            'display:flex; flex-direction:column; gap:3px; align-items:flex-end; padding:3px 0; transition:right .18s, opacity .18s;';
        document.body.appendChild(dock);
        cdDragSetup(dock);
        return dock;
    }

    function cdDragSetup(dock) {
        const grip = document.createElement('div');
        grip.textContent = '⠿';
        grip.title = '드래그해서 위치 옮기기';
        grip.dataset.slot = '0';
        grip.style.cssText = 'width:18px; height:15px; line-height:15px; text-align:center; color:#999;' +
            'cursor:grab; font-size:11px; background:rgba(0,0,0,.55); border-radius:4px 0 0 4px; user-select:none;';
        dock.appendChild(grip);
        let on = false, sy = 0, st = 0;
        grip.addEventListener('mousedown', (e) => {
            on = true; sy = e.clientY; st = dock.getBoundingClientRect().top;
            e.preventDefault(); e.stopPropagation();
        });
        document.addEventListener('mousemove', (e) => {
            if (!on) return;
            const p = Math.max(1, Math.min(90, ((st + e.clientY - sy) / window.innerHeight) * 100));
            dock.style.top = p + '%';
        });
        document.addEventListener('mouseup', () => {
            if (!on) return;
            on = false;
            try { localStorage.setItem('cd_dock_pos', JSON.stringify({ top: parseFloat(dock.style.top) })); } catch (e) {}
        });
    }

    // 버튼은 어떤 상황에서도 숨기지 않는다.
    // 이전 버전은 케덕 모달과 겹치면 숨겼는데, 케덕은 Radix UI라 닫힌 모달도 DOM에
    // 남아 있어서 메인 화면에서 버튼이 아예 안 보이는 사고가 났다.
    // 가리면 ⠿ 를 잡고 옮기면 된다. 숨기는 판단은 스크립트가 하지 않는다.
    let cdSpec = null;

    function cdAddLauncher(slot, label, title, color, onClick) {
        cdSpec = { slot, label, title, color, onClick };
        return cdMountLauncher();
    }

    function cdMountLauncher() {
        if (!cdSpec) return null;
        const dock = cdDock();
        let b = dock.querySelector('button[data-slot="' + cdSpec.slot + '"]');
        if (b) return b;
        b = document.createElement('button');
        b.type = 'button'; b.textContent = cdSpec.label; b.title = cdSpec.title;
        b.dataset.slot = String(cdSpec.slot);
        b.style.cssText = 'width:34px; height:34px; border:none; border-radius:9px 0 0 9px; cursor:pointer;' +
            'background:' + cdSpec.color + '; color:#111; font-size:15px; line-height:1; flex:0 0 auto; position:relative;' +
            'box-shadow:-2px 2px 8px rgba(0,0,0,.6); outline:1px solid rgba(255,255,255,.25);';
        b.addEventListener('click', e => { e.stopPropagation(); cdSpec.onClick(); });
        dock.appendChild(b);
        Array.from(dock.children)
            .sort((x, y) => (+x.dataset.slot || 99) - (+y.dataset.slot || 99))
            .forEach(el => dock.appendChild(el));
        return b;
    }

    // 케덕은 SPA라서 화면을 갈아치울 때 버튼이 같이 날아갈 수 있다. 사라졌으면 다시 붙인다.
    setInterval(() => {
        if (!cdSpec) return;
        const dock = document.getElementById('cd-dock');
        if (!dock || !document.body.contains(dock) || !dock.querySelector('button[data-slot="' + cdSpec.slot + '"]')) {
            cdMountLauncher();
        }
    }, 1500);

    // 독은 항상 오른쪽 끝에 고정한다. 패널들이 right:40px 로 비켜 앉아 있어서 겹치지 않는다.
    // 예전에는 패널을 열 때 독을 패널 폭만큼 밀었는데, 되돌리지 못하는 경로가 있어서
    // 메인 화면에서 독이 right:400px 인 채로 화면 중앙에 떠 있는 사고가 났다. (진단 리포트로 확인)
    // 인자는 받기만 하고 무시한다 — 잘못 남은 위치도 이 함수가 호출될 때 원복된다.
    function cdDockOffset() {
        cdDock().style.right = '0px';
    }

    GM_addStyle(`
        #cda-panel {
            display:none; position:fixed; top:0; right:40px; bottom:0; width:340px; max-width:94vw;
            background:#101410; color:#e6ece6; z-index:2147481400; box-sizing:border-box; padding:18px;
            border-left:1px solid #24301f; box-shadow:-10px 0 34px rgba(0,0,0,.65); overflow-y:auto; font-size:13px;
        }
        #cda-panel h3 { margin:0 0 14px; font-size:15px; color:#fff; border-left:4px solid #4ade80; padding-left:10px; }
        .cda-card { background:#161c15; border:1px solid #263124; border-radius:9px; padding:13px; margin-bottom:11px; }
        .cda-big { font-size:15px; font-weight:bold; }
        .cda-ok { color:#4ade80; }
        .cda-no { color:#fbbf24; }
        .cda-sub { font-size:11.5px; color:#8ba189; margin-top:5px; line-height:1.6; }
        .cda-cal { display:grid; grid-template-columns:repeat(10, 1fr); gap:4px; margin-top:10px; }
        .cda-dot { aspect-ratio:1; border-radius:4px; background:#20291f; }
        .cda-dot.hit { background:#4ade80; }
        .cda-btn { width:100%; padding:9px; margin-top:8px; border:none; border-radius:7px;
            font-weight:bold; font-size:12.5px; cursor:pointer; }
        .cda-btn.g { background:#4ade80; color:#08210f; }
        .cda-btn.s { background:#232a22; color:#cfe0cd; }
        .cda-row { display:flex; align-items:center; gap:9px; margin-top:9px; }
        .cda-row input { width:16px; height:16px; accent-color:#4ade80; }
        .cda-row label { font-size:12px; color:#cfe0cd; cursor:pointer; }
        .cda-found { background:#0d120c; border:1px solid #223021; border-radius:7px; padding:9px;
            margin-top:9px; font-size:11.5px; color:#9fb59d; line-height:1.7; max-height:150px; overflow-y:auto; }
        .cda-found button { display:block; width:100%; text-align:left; margin:3px 0; padding:6px 8px;
            background:#1a231a; border:1px solid #2b3a2a; border-radius:5px; color:#dbeada;
            font-size:11.5px; cursor:pointer; }
        .cda-found button:hover { border-color:#4ade80; }
        #cda-badge {
            position:absolute; top:-3px; right:-3px; width:11px; height:11px; border-radius:50%;
            background:#fbbf24; border:2px solid #101410; display:none;
        }
    `);

    let panel, launcher;

    function build() {
        panel = document.createElement('div');
        panel.id = 'cda-panel';
        panel.innerHTML = `
            <h3>출석 도우미</h3>
            <div class="cda-card">
                <div class="cda-big" id="cda-state">확인 중...</div>
                <div class="cda-sub" id="cda-streak"></div>
                <div class="cda-cal" id="cda-cal"></div>
                <div class="cda-sub">최근 30일 · 초록칸이 출석한 날입니다</div>
            </div>

            <button type="button" class="cda-btn g" id="cda-run">화면에서 출석 버튼 찾아 누르기</button>
            <button type="button" class="cda-btn s" id="cda-mark">오늘 출석했다고 직접 기록</button>

            <div class="cda-row">
                <input type="checkbox" id="cda-auto" ${cfg.autoClick ? 'checked' : ''}>
                <label for="cda-auto">출석 버튼이 화면에 뜨면 자동으로 누르기</label>
            </div>
            <div class="cda-row">
                <input type="checkbox" id="cda-noti" ${cfg.notify ? 'checked' : ''}>
                <label for="cda-noti">오늘 안 했으면 런처에 노란 점 표시</label>
            </div>

            <div class="cda-sub" style="margin-top:14px;">지금 화면에서 찾은 후보</div>
            <div class="cda-found" id="cda-found">검색 중...</div>

            <button type="button" class="cda-btn s" id="cda-rescan">다시 검색</button>
            <button type="button" class="cda-btn s" id="cda-close">닫기</button>
        `;
        document.body.appendChild(panel);
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            panel.addEventListener(t, e => e.stopPropagation()));

        const q = s => panel.querySelector(s);
        q('#cda-close').addEventListener('click', () => { panel.style.display = 'none'; cdDockOffset(0); });
        q('#cda-run').addEventListener('click', () => clickBest(true));
        q('#cda-mark').addEventListener('click', () => { mark(); toast('오늘 출석으로 기록했습니다'); });
        q('#cda-rescan').addEventListener('click', () => renderFound());
        q('#cda-auto').addEventListener('change', e => { cfg.autoClick = e.target.checked; GM_setValue(CFG_KEY, cfg); });
        q('#cda-noti').addEventListener('change', e => {
            cfg.notify = e.target.checked; GM_setValue(CFG_KEY, cfg); renderBadge();
        });
    }

    /* ===================== 후보 탐색 ===================== */
    function candidates() {
        const out = [];
        const seen = new Set();
        document.querySelectorAll('button, [role="button"], a').forEach(el => {
            if (el.closest('#cda-panel, #cd-dock')) return;
            const t = (el.innerText || '').trim();
            if (!t || t.length > 14) return;
            if (!KEYWORDS.some(k => t.includes(k))) return;
            if (seen.has(t)) return;
            // 화면에 실제로 보이는 것만
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return;
            seen.add(t);
            out.push({ el, text: t, disabled: !!el.disabled || /완료|받음/.test(t) });
        });
        // 키워드 우선순위 순으로 정렬
        out.sort((a, b) => {
            const ra = KEYWORDS.findIndex(k => a.text.includes(k));
            const rb = KEYWORDS.findIndex(k => b.text.includes(k));
            return ra - rb;
        });
        return out;
    }

    function clickBest(manual) {
        const list = candidates().filter(c => !c.disabled);
        if (!list.length) {
            if (manual) toast('화면에서 출석 버튼을 못 찾았습니다. 출석 화면을 먼저 열어주세요.');
            return false;
        }
        list[0].el.click();
        mark();
        toast(`"${list[0].text}" 눌렀습니다`);
        setTimeout(() => { renderFound(); renderState(); }, 1200);
        return true;
    }

    function mark() {
        const d = today();
        if (!log.includes(d)) {
            log.push(d);
            if (log.length > 400) log = log.slice(-400);
            GM_setValue(LOG_KEY, log);
        }
        renderState();
        renderBadge();
    }

    /* ===================== 렌더 ===================== */
    function renderState() {
        if (!panel) return;
        const done = log.includes(today());
        const st = panel.querySelector('#cda-state');
        st.textContent = done ? '오늘 출석 완료' : '오늘 아직 안 했습니다';
        st.className = 'cda-big ' + (done ? 'cda-ok' : 'cda-no');

        // 연속 일수
        let streak = 0;
        const d = new Date();
        for (;;) {
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            if (!log.includes(key)) break;
            streak++;
            d.setDate(d.getDate() - 1);
        }
        panel.querySelector('#cda-streak').textContent = `연속 ${streak}일 · 총 ${log.length}일 기록`;

        const cal = panel.querySelector('#cda-cal');
        cal.innerHTML = '';
        for (let i = 29; i >= 0; i--) {
            const dt = new Date();
            dt.setDate(dt.getDate() - i);
            const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
            const dot = document.createElement('div');
            dot.className = 'cda-dot' + (log.includes(key) ? ' hit' : '');
            dot.title = key;
            cal.appendChild(dot);
        }
    }

    function renderFound() {
        if (!panel) return;
        const box = panel.querySelector('#cda-found');
        const list = candidates();
        if (!list.length) {
            box.innerHTML = `<span style="color:#6f8a6d;">지금 화면에는 출석 관련 버튼이 없습니다.
                케덕에서 출석/보상 화면을 열고 "다시 검색"을 눌러보세요.</span>`;
            return;
        }
        box.innerHTML = '';
        list.forEach(c => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = (c.disabled ? '· (비활성) ' : '· ') + c.text;
            b.addEventListener('click', () => {
                c.el.click(); mark(); toast(`"${c.text}" 눌렀습니다`);
            });
            box.appendChild(b);
        });
    }

    // 워치독이 버튼을 다시 붙이면 예전 참조는 죽으므로, 매번 독에서 찾아온다.
    function renderBadge() {
        const dock = document.getElementById('cd-dock');
        const btn = dock ? dock.querySelector('button[data-slot="' + CD_SLOT + '"]') : null;
        if (!btn) return;
        let badge = btn.querySelector('#cda-badge');
        if (!badge) {
            badge = document.createElement('span');
            badge.id = 'cda-badge';
            btn.appendChild(badge);
        }
        badge.style.display = (cfg.notify && !log.includes(today())) ? 'block' : 'none';
    }

    function toast(msg) {
        const old = document.getElementById('cda-toast');
        if (old) old.remove();
        const t = document.createElement('div');
        t.id = 'cda-toast';
        t.textContent = msg;
        t.style.cssText = `position:fixed; left:50%; transform:translateX(-50%); bottom:28px;
            background:#4ade80; color:#08210f; padding:9px 18px; border-radius:999px; font-size:12.5px;
            font-weight:bold; z-index:2147483200; box-shadow:0 4px 14px rgba(0,0,0,.5); pointer-events:none;`;
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 2000);
    }

    function start() {
        build();
        launcher = cdAddLauncher(CD_SLOT, '📅', '출석 도우미', '#4ade80', () => {
            const on = panel.style.display === 'block';
            panel.style.display = on ? 'none' : 'block';
            cdDockOffset(on ? 0 : panel.offsetWidth);
            if (!on) { renderState(); renderFound(); }
        });
        renderState();
        renderBadge();

        // 사용자가 케덕의 출석 버튼을 직접 눌렀을 때도 기록에 남긴다
        document.addEventListener('click', (e) => {
            const el = e.target.closest?.('button, [role="button"], a');
            if (!el || el.closest('#cda-panel, #cd-dock')) return;
            const t = (el.innerText || '').trim();
            if (t && t.length <= 14 && KEYWORDS.some(k => t.includes(k))) {
                setTimeout(mark, 400);
            }
        }, true);

        // 자동 클릭 옵션: 오늘 안 했고 버튼이 보이면 한 번만 시도
        if (cfg.autoClick) {
            let tries = 0;
            const iv = setInterval(() => {
                tries++;
                if (tries > 20 || log.includes(today())) { clearInterval(iv); return; }
                if (clickBest(false)) clearInterval(iv);
            }, 1500);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
