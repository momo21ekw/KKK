// ==UserScript==
// @name         케덕 5. 글자수 · 모델 기록
// @namespace    caveduck-manager
// @version      2.0
// @description  캐릭터가 보낸 메시지와 내가 쓴 메시지의 글자수를 각각 세고, 평균 대비 몇 % 늘었/줄었는지 보여줍니다. 메시지에 마우스를 올리면 그 메시지의 글자수가 바로 뜹니다. 어떤 모델로 받았는지도 함께 기록합니다.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const LOG_KEY = 'cds_log';      // [{ts, room, model, chars, role}] - 관찰한 순간에만 모델을 알 수 있으므로 별도 기록
    const ROOM_KEY = 'cds_rooms';   // { roomId: {name, model, charCount, charTotal, charMax, charMin, meCount, meTotal, ts} }
    const CFG_KEY = 'cds_cfg';

    let log = GM_getValue(LOG_KEY, []);
    let rooms = GM_getValue(ROOM_KEY, {});
    let cfg = { hud: true, hover: true, ...GM_getValue(CFG_KEY, {}) };

    const MAX_LOG = 800;

    function isChatRoom() { return /\/talk\//.test(location.pathname); }
    function roomId() {
        const m = location.pathname.match(/\/talk\/([A-Za-z0-9-]{6,})/);
        return m ? m[1] : '';
    }

    /* ===================== 공용 런처 독 ===================== */
    const CD_SLOT = 5;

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
        #cds-panel {
            display:none; position:fixed; top:0; right:40px; bottom:0; width:420px; max-width:96vw;
            background:#0f1116; color:#e6e9ef; z-index:2147481300; box-sizing:border-box; padding:18px;
            border-left:1px solid #232833; box-shadow:-10px 0 34px rgba(0,0,0,.65); overflow-y:auto; font-size:13px;
        }
        #cds-panel h3 { margin:0 0 6px; font-size:15px; color:#fff; border-left:4px solid #ff9f43; padding-left:10px; }
        .cds-card { background:#151922; border:1px solid #242b38; border-radius:9px; padding:14px; margin-bottom:11px; }
        .cds-cap { font-size:11.5px; color:#ff9f43; font-weight:bold; letter-spacing:.2px; margin-bottom:8px; }
        .cds-big { font-size:30px; font-weight:800; font-family:monospace; line-height:1; }
        .cds-big small { font-size:12px; color:#7d8798; font-weight:400; font-family:inherit; }
        .cds-up { color:#4ade80; } .cds-flat { color:#ffd93d; } .cds-down { color:#ff6b6b; }
        .cds-kv { display:flex; justify-content:space-between; font-size:12px; padding:5px 0;
            border-bottom:1px solid #1b2029; color:#9aa5b6; }
        .cds-kv:last-child { border-bottom:none; }
        .cds-kv b { color:#eef2f8; font-family:monospace; font-weight:600; }

        .cds-chart { position:relative; display:flex; align-items:flex-end; gap:2px; height:100px;
            background:#0b0d12; border:1px solid #1e242f; border-radius:8px; padding:8px; overflow:hidden; }
        .cds-bar { flex:1 1 auto; min-width:2px; border-radius:2px 2px 0 0; background:#4ade80; }
        .cds-bar.mid { background:#ffd93d; } .cds-bar.low { background:#ff6b6b; }
        .cds-bar.me { background:#5b8def; }
        .cds-avg { position:absolute; left:8px; right:8px; border-top:1px dashed #ff9f43; }
        .cds-axis { display:flex; justify-content:space-between; font-size:10px; color:#5d6675; margin-top:5px; }

        .cds-tbl { width:100%; border-collapse:collapse; font-size:11.5px; }
        .cds-tbl th { text-align:left; color:#7d8798; font-weight:400; padding:5px 3px; border-bottom:1px solid #232833; }
        .cds-tbl td { padding:6px 3px; border-bottom:1px solid #1a1f28; color:#c8d0dc; }
        .cds-tbl td.n { text-align:right; font-family:monospace; }
        .cds-btn { width:100%; padding:9px; margin-top:8px; border:none; border-radius:7px;
            font-weight:bold; font-size:12.5px; cursor:pointer; background:#242b38; color:#cfd6e2; }
        .cds-row { display:flex; align-items:center; gap:9px; margin-top:9px; }
        .cds-row input { width:16px; height:16px; accent-color:#ff9f43; }
        .cds-row label { font-size:12px; color:#c8d0dc; cursor:pointer; }
        .cds-note { font-size:11px; color:#6b7382; line-height:1.6; margin-top:10px; }

        /* 메시지에 마우스를 올렸을 때 뜨는 글자수 툴팁 */
        #cds-tip {
            position:fixed; z-index:2147483500; pointer-events:none; display:none;
            background:rgba(10,12,16,.96); border:1px solid #2f3a4a; border-radius:8px;
            padding:7px 11px; font-size:11.5px; line-height:1.6; color:#dbe2ec;
            box-shadow:0 4px 16px rgba(0,0,0,.6); max-width:280px;
        }
        #cds-tip b { font-family:monospace; color:#fff; }
        #cds-tip .role { font-weight:bold; }
        #cds-tip .char { color:#ff9f43; } #cds-tip .me { color:#5b8def; }

        /* 채팅 화면 상주 표시 */
        #cds-hud {
            position:fixed; right:14px; bottom:96px; z-index:2147482900;
            background:rgba(15,17,22,.94); border:1px solid #2b3340; border-radius:10px;
            padding:8px 12px; font-size:11.5px; color:#c8d0dc; line-height:1.65;
            box-shadow:0 4px 16px rgba(0,0,0,.5); cursor:pointer; max-width:210px;
        }
        #cds-hud b { font-family:monospace; color:#fff; }
        #cds-hud .m { color:#ff9f43; font-weight:bold; }
    `);

    /* ===================== 메시지 인식 =====================
       케덕은 메시지 본문을 contain:paint 컨테이너 안에 넣고, 지문/대사를 각각
         지문: <span style="color: var(--color-desc-message)">
         대사: <span style="color: var(--color-char-message)">
       로 칠한다. 이 CSS 변수 이름이 곧 화자 구분이므로, 클래스명 대신 이걸 쓴다. */
    const MSG_SEL = 'div[class*="contain:paint"]';

    // 실제 확인된 색 변수는 3종이다:
    //   --color-char-message  캐릭터 대사
    //   --color-user-message  내 대사
    //   --color-desc-message  지문 (캐릭터도 쓰고 내가 쓴 지문에도 쓰인다)
    // desc 는 화자 구분이 아니라 "지문"이라는 표시일 뿐인데,
    // 이전 버전은 desc 를 캐릭터 신호로 취급해서 내 메시지를 전부 캐릭터로 세고 있었다.
    // (내 메시지 블록에도 desc span 이 섞여 있다 — 진단으로 확인됨)
    // 그래서 char / user 변수만 화자 판정에 쓴다.
    function classify(el) {
        const html = el.innerHTML || '';
        const u = (html.match(/--color-user-message/g) || []).length;
        const c = (html.match(/--color-char-message/g) || []).length;
        if (u && c) return u >= c ? 'me' : 'char';
        if (u) return 'me';
        if (c) return 'char';

        // 대사가 없고 지문만 있는 메시지는 변수로 구분이 안 된다. 이때는 구조로 판단한다.
        // 확인된 구조: 한 턴이 #chat-message-{번호} 로 묶이고,
        //   내 메시지는 그 안의 .mb-4 래퍼 안에, 캐릭터 메시지는 직속 자식으로 들어간다.
        const p = el.parentElement;
        if (p) {
            if (p.classList && p.classList.contains('mb-4')) return 'me';
            if (p.id && /^chat-message-/.test(p.id)) return 'char';
        }
        return 'other';
    }

    // 한 턴을 묶는 컨테이너 id (#chat-message-505883392). 중복 집계 방지에 쓴다.
    function turnId(el) {
        const host = el.closest('[id^="chat-message-"]');
        return host ? host.id : '';
    }

    function scanMessages() {
        const out = [];
        document.querySelectorAll(MSG_SEL).forEach(el => {
            if (el.closest('#cds-panel, #cd-dock, #cdc-panel, #cdn-panel, #cdp-panel, #cda-panel, #cdg-panel')) return;
            const text = (el.innerText || '').replace(/\u200b/g, '');
            const chars = text.length;
            if (chars < 1) return;
            out.push({ el, role: classify(el), chars, bare: text.replace(/\s/g, '').length });
        });
        return out;
    }

    /* ===================== 모델 인식 =====================
       모델 선택창의 각 항목은 img[alt="gemini-2.5-pro"] 형태의 슬러그를 갖고 있고,
       현재 선택된 항목에는 bg-background-900 shadow-lg 가 붙는다.
       채팅 화면 입력창 옆에도 같은 슬러그 이미지 + 이름이 노출된다. */
    const SLUG_RE = /^(gemini|claude|gpt|deepseek|glm|breeze|momo|donald|huey|grok|llama|qwen|mistral)[-.\d]/i;
    const SLUG_EXACT = /^(breeze|momo|huey|donald|donald-v2|gpt|glm)$/i;
    const NAME_RE = /\b(gemini|claude|gpt|deepseek|glm|breeze|momo|donald|huey)\b/i;

    function prettySlug(slug) {
        return String(slug)
            .replace(/-v(\d)/i, ' $1')
            .split('-')
            .map(w => /^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ')
            .replace(/\s(\d)\.(\d)/, ' $1.$2');
    }

    function findInput() {
        return document.querySelector('textarea[name="userInput"]')
            || document.querySelector('form textarea')
            || document.querySelector('textarea');
    }

    function isModelSlug(alt) {
        const a = String(alt || '');
        return SLUG_RE.test(a) || SLUG_EXACT.test(a);
    }

    // 이름 span 은 좁은 화면에서 hidden 클래스가 붙어 렌더되지 않는다.
    // 그러면 innerText 는 빈 문자열이 되므로 반드시 textContent 를 읽어야 한다.
    function btnLabel(btn) {
        if (!btn) return '';
        const span = btn.querySelector('span');
        const t = ((span ? span.textContent : btn.textContent) || '').trim().replace(/\s+/g, ' ');
        return t.length <= 30 ? t : '';
    }

    function detectModel() {
        // 1) 케덕이 모델 선택 버튼에 직접 달아둔 표식. 가장 확실하다.
        //    <button data-tour="chat-model-selector"><img alt="gemini-2.5-pro"><span>Gemini 2.5 Pro</span>
        const anchor = document.querySelector('[data-tour="chat-model-selector"]');
        if (anchor) {
            const t = btnLabel(anchor);
            if (t && NAME_RE.test(t)) return t;
            const img = anchor.querySelector('img[alt]');
            if (img && isModelSlug(img.getAttribute('alt'))) return prettySlug(img.getAttribute('alt'));
            if (t) return t;
        }

        // 2) 모델 선택창이 열려 있으면 선택된 항목
        const picked = document.querySelector('button.bg-background-900.shadow-lg img[alt]');
        if (picked && isModelSlug(picked.getAttribute('alt'))) {
            const label = picked.closest('button');
            const t = label ? (label.querySelector('.text-left') || {}).textContent : '';
            if (t && t.trim()) return t.trim();
            return prettySlug(picked.getAttribute('alt'));
        }

        // 3) 입력창 주변의 모델 아이콘
        const input = findInput();
        const scope = input ? (input.closest('form') || input.parentElement?.parentElement || document) : document;
        for (const img of scope.querySelectorAll('img[alt]')) {
            if (!isModelSlug(img.getAttribute('alt'))) continue;
            const t = btnLabel(img.closest('button, [role="button"]'));
            if (t && NAME_RE.test(t)) return t;
            return prettySlug(img.getAttribute('alt'));
        }

        // 4) 화면 전체에서 슬러그 이미지
        for (const img of document.querySelectorAll('img[alt]')) {
            if (!isModelSlug(img.getAttribute('alt'))) continue;
            const t = btnLabel(img.closest('button, [role="button"]'));
            if (t && NAME_RE.test(t)) return t;
            return prettySlug(img.getAttribute('alt'));
        }

        // 5) 텍스트만으로
        for (const el of document.querySelectorAll('button, [role="button"]')) {
            const t = btnLabel(el);
            if (t && NAME_RE.test(t)) return t;
        }
        return '알 수 없음';
    }

    /* ===================== 집계 ===================== */
    const avg = (a) => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0;

    function pct(v, base) {
        if (!base) return null;
        return Math.round(((v - base) / base) * 100);
    }
    function pctText(p) {
        if (p === null) return '-';
        if (p > 0) return '▲ ' + p + '% 늘었음';
        if (p < 0) return '▼ ' + Math.abs(p) + '% 줄었음';
        return '= 평균과 같음';
    }
    function pctClass(p) {
        if (p === null) return 'cds-flat';
        if (p >= 5) return 'cds-up';
        if (p <= -5) return 'cds-down';
        return 'cds-flat';
    }

    // 이 방 통계는 화면 DOM에서 매번 다시 세므로 저장값이 어긋날 일이 없다.
    function roomStats() {
        const msgs = scanMessages();
        const charLens = msgs.filter(m => m.role === 'char').map(m => m.chars);
        const meLens = msgs.filter(m => m.role === 'me').map(m => m.chars);
        return {
            msgs,
            charLens, meLens,
            charAvg: avg(charLens), meAvg: avg(meLens),
            charMax: charLens.length ? Math.max.apply(null, charLens) : 0,
            charMin: charLens.length ? Math.min.apply(null, charLens) : 0
        };
    }

    // 전체 평균(모든 방)은 방별 누적을 저장해서 계산한다
    function saveRoomAggregate(st, model) {
        const id = roomId();
        if (!id || !st.charLens.length) return;
        rooms[id] = {
            model: model || (rooms[id] && rooms[id].model) || '',
            charCount: st.charLens.length,
            charTotal: st.charLens.reduce((a, b) => a + b, 0),
            charMax: st.charMax,
            charMin: st.charMin,
            meCount: st.meLens.length,
            meTotal: st.meLens.reduce((a, b) => a + b, 0),
            ts: Date.now()
        };
        GM_setValue(ROOM_KEY, rooms);
    }

    function globalAvg() {
        let n = 0, sum = 0, mn = 0, ms = 0;
        Object.values(rooms).forEach(r => {
            n += r.charCount || 0; sum += r.charTotal || 0;
            mn += r.meCount || 0; ms += r.meTotal || 0;
        });
        return {
            charAvg: n ? Math.round(sum / n) : 0, charCount: n,
            meAvg: mn ? Math.round(ms / mn) : 0, meCount: mn
        };
    }

    /* ===================== 새 응답 감지 (모델 기록용) ===================== */
    const seen = new WeakSet();
    let watchEl = null, watchLen = 0, still = 0, grew = false;

    function tick() {
        if (!isChatRoom()) return;
        const msgs = scanMessages();
        if (!msgs.length) return;

        const last = msgs[msgs.length - 1];
        if (last.el !== watchEl) {
            watchEl = last.el; watchLen = last.chars; still = 0; grew = false;
            return;
        }
        if (last.chars > watchLen) { watchLen = last.chars; still = 0; grew = true; return; }
        if (!grew) return;                    // 처음부터 완성돼 있던 블록은 무시
        still++;
        if (still < 2) return;

        grew = false;
        if (seen.has(last.el)) return;
        seen.add(last.el);

        const model = detectModel();
        log.push({ ts: Date.now(), room: roomId(), model, chars: last.chars, role: last.role });
        if (log.length > MAX_LOG) log = log.slice(-MAX_LOG);
        GM_setValue(LOG_KEY, log);

        const st = roomStats();
        saveRoomAggregate(st, model);
        renderHud();
        if (panel && panel.style.display === 'block') renderPanel();
    }

    /* ===================== 호버 툴팁 ===================== */
    let tip;

    function setupHover() {
        tip = document.createElement('div');
        tip.id = 'cds-tip';
        document.body.appendChild(tip);

        document.addEventListener('mouseover', (e) => {
            if (!cfg.hover) return;
            const el = e.target.closest ? e.target.closest(MSG_SEL) : null;
            if (!el || el.closest('#cds-panel, #cd-dock')) { tip.style.display = 'none'; return; }

            const text = (el.innerText || '').replace(/\u200b/g, '');
            const chars = text.length;
            if (chars < 1) { tip.style.display = 'none'; return; }

            const role = classify(el);
            const st = roomStats();
            const base = role === 'char' ? st.charAvg : st.meAvg;
            const g = globalAvg();
            const gBase = role === 'char' ? g.charAvg : g.meAvg;
            const p = pct(chars, base);
            const gp = pct(chars, gBase);
            const label = role === 'char' ? '캐릭터' : (role === 'me' ? '내 메시지' : '분류 불명');
            const cls = role === 'char' ? 'char' : 'me';

            tip.innerHTML = `<span class="role ${cls}">${label}</span> <b>${chars.toLocaleString()}</b>자
                <span style="color:#6b7382">(공백 제외 ${text.replace(/\s/g, '').length.toLocaleString()})</span><br>
                이 방 평균 <b>${base.toLocaleString()}</b> · <span class="${pctClass(p)}">${pctText(p)}</span><br>
                전체 평균 <b>${gBase.toLocaleString()}</b> · <span class="${pctClass(gp)}">${pctText(gp)}</span>`;
            tip.style.display = 'block';
        }, true);

        document.addEventListener('mousemove', (e) => {
            if (tip.style.display !== 'block') return;
            const pad = 14;
            let x = e.clientX + pad, y = e.clientY + pad;
            const r = tip.getBoundingClientRect();
            if (x + r.width > window.innerWidth - 8) x = e.clientX - r.width - pad;
            if (y + r.height > window.innerHeight - 8) y = e.clientY - r.height - pad;
            tip.style.left = Math.max(4, x) + 'px';
            tip.style.top = Math.max(4, y) + 'px';
        }, true);

        document.addEventListener('mouseout', (e) => {
            const el = e.target.closest ? e.target.closest(MSG_SEL) : null;
            if (el) tip.style.display = 'none';
        }, true);
    }

    /* ===================== HUD ===================== */
    let hud;
    function renderHud() {
        const panelOpen = panel && panel.style.display === 'block';
        if (!cfg.hud || !isChatRoom() || panelOpen) { if (hud) hud.style.display = 'none'; return; }

        if (!hud) {
            hud = document.createElement('div');
            hud.id = 'cds-hud';
            hud.title = '클릭하면 상세 통계';
            hud.addEventListener('click', (e) => { e.stopPropagation(); openPanel(true); });
            document.body.appendChild(hud);
        }
        hud.style.display = 'block';

        const st = roomStats();
        const model = detectModel();
        const g = globalAvg();
        const lastChar = st.charLens.length ? st.charLens[st.charLens.length - 1] : 0;
        const p = pct(lastChar, st.charAvg);
        const gp = pct(lastChar, g.charAvg);

        if (!st.charLens.length) {
            hud.innerHTML = `<span class="m">${esc(model)}</span><br>아직 캐릭터 메시지가 없습니다`;
            return;
        }
        hud.innerHTML = `<span class="m">${esc(model)}</span><br>
            마지막 캐릭터 <b>${lastChar.toLocaleString()}</b>자<br>
            이 방 평균 <b>${st.charAvg.toLocaleString()}</b> <span class="${pctClass(p)}">${p === null ? '' : (p > 0 ? '+' : '') + p + '%'}</span><br>
            전체 평균 <b>${g.charAvg.toLocaleString()}</b> <span class="${pctClass(gp)}">${gp === null ? '' : (gp > 0 ? '+' : '') + gp + '%'}</span>`;
    }

    /* ===================== 패널 ===================== */
    let panel;

    function build() {
        panel = document.createElement('div');
        panel.id = 'cds-panel';
        document.body.appendChild(panel);
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            panel.addEventListener(t, e => e.stopPropagation()));
    }

    function openPanel(force) {
        const on = panel.style.display === 'block';
        const show = force === undefined ? !on : force;
        panel.style.display = show ? 'block' : 'none';
        cdDockOffset(show ? panel.offsetWidth : 0);
        if (show) renderPanel();
        renderHud();
    }

    function renderPanel() {
        const st = roomStats();
        const model = detectModel();
        const g = globalAvg();
        saveRoomAggregate(st, model);

        const lastChar = st.charLens.length ? st.charLens[st.charLens.length - 1] : 0;
        const pRoom = pct(lastChar, st.charAvg);
        const pAll = pct(lastChar, g.charAvg);

        // 모델별 집계 (관찰 기록 기준)
        const byModel = {};
        log.forEach(x => {
            if (x.role !== 'char') return;
            const k = x.model || '알 수 없음';
            (byModel[k] = byModel[k] || []).push(x.chars);
        });
        const logAvg = avg(log.filter(x => x.role === 'char').map(x => x.chars));

        // 이 방 메시지를 시간 순서대로 막대로
        const series = st.msgs.slice(-40);
        const maxLen = Math.max(1, ...series.map(m => m.chars));
        const avgY = st.charAvg && maxLen ? (1 - st.charAvg / maxLen) * 84 : 0;

        const unknown = st.msgs.filter(m => m.role === 'other').length;

        panel.innerHTML = `
            <h3>글자수 · 모델 기록</h3>
            <div style="font-size:11.5px; color:#6b7382; margin-bottom:12px;">
                지금 화면에 있는 메시지를 직접 세서 만든 값입니다. 메시지에 마우스를 올리면 그 메시지 글자수가 바로 뜹니다.
            </div>

            <div class="cds-card">
                <div class="cds-cap">현재 모델</div>
                <div class="cds-big" style="font-size:19px; color:#fff;">${esc(model)}</div>
                <div style="margin-top:12px;">
                    <div class="cds-kv"><span>마지막 캐릭터 메시지</span><b>${lastChar.toLocaleString()}자</b></div>
                    <div class="cds-kv"><span>이 방 캐릭터 평균 대비</span><b class="${pctClass(pRoom)}">${pctText(pRoom)}</b></div>
                    <div class="cds-kv"><span>전체 평균 대비</span><b class="${pctClass(pAll)}">${pctText(pAll)}</b></div>
                </div>
            </div>

            <div class="cds-card">
                <div class="cds-cap">이 채팅방</div>
                <div class="cds-kv"><span>캐릭터 메시지</span><b>${st.charLens.length}개</b></div>
                <div class="cds-kv"><span>캐릭터 평균 글자수</span><b>${st.charAvg.toLocaleString()}자</b></div>
                <div class="cds-kv"><span>가장 긴 / 짧은 캐릭터 메시지</span><b>${st.charMax.toLocaleString()} / ${st.charMin.toLocaleString()}</b></div>
                <div class="cds-kv"><span>내 메시지</span><b>${st.meLens.length}개</b></div>
                <div class="cds-kv"><span>내 평균 글자수</span><b>${st.meAvg.toLocaleString()}자</b></div>
                ${unknown ? `<div class="cds-kv"><span style="color:#ffd93d">분류 불명</span><b>${unknown}개</b></div>` : ''}
            </div>

            <div class="cds-card">
                <div class="cds-cap">이 방 메시지 길이 (최근 ${series.length}개)</div>
                <div class="cds-chart">
                    ${st.charAvg ? `<div class="cds-avg" style="top:${8 + avgY}px;"></div>` : ''}
                    ${series.map(m => {
                        const h = Math.max(3, Math.round((m.chars / maxLen) * 100));
                        let cls = m.role === 'me' ? ' me' : '';
                        if (m.role === 'char' && st.charAvg) {
                            const r = m.chars / st.charAvg;
                            cls = r >= 1 ? '' : (r >= 0.8 ? ' mid' : ' low');
                        }
                        return `<div class="cds-bar${cls}" style="height:${h}%"
                            title="${m.role === 'char' ? '캐릭터' : '나'} · ${m.chars}자"></div>`;
                    }).join('')}
                </div>
                <div class="cds-axis"><span>파랑 = 내 메시지</span><span>주황 점선 = 캐릭터 평균</span><span>최근 →</span></div>
            </div>

            <div class="cds-card">
                <div class="cds-cap">모델별 캐릭터 응답 길이</div>
                ${Object.keys(byModel).length === 0
                    ? `<div style="font-size:12px;color:#6b7382;line-height:1.6;">아직 기록이 없습니다.
                        모델은 응답을 받는 순간에만 알 수 있어서, 스크립트를 깐 뒤에 받은 응답부터 쌓입니다.</div>`
                    : `<table class="cds-tbl">
                        <tr><th>모델</th><th class="n">응답</th><th class="n">평균 글자</th><th class="n">기록 평균 대비</th></tr>
                        ${Object.keys(byModel).sort((a, b) => byModel[b].length - byModel[a].length).map(k => {
                            const a = avg(byModel[k]);
                            const p = pct(a, logAvg);
                            return `<tr><td>${esc(k)}</td><td class="n">${byModel[k].length}</td>
                                <td class="n">${a.toLocaleString()}</td>
                                <td class="n ${pctClass(p)}">${p === null ? '-' : (p > 0 ? '+' : '') + p + '%'}</td></tr>`;
                        }).join('')}
                       </table>`}
            </div>

            <div class="cds-card">
                <div class="cds-cap">지나온 채팅방 (${Object.keys(rooms).length}개)</div>
                ${Object.keys(rooms).length === 0
                    ? `<div style="font-size:12px;color:#6b7382;">아직 없습니다.</div>`
                    : `<table class="cds-tbl">
                        <tr><th>방</th><th>마지막 모델</th><th class="n">캐릭터 평균</th><th class="n">개수</th></tr>
                        ${Object.entries(rooms).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0)).slice(0, 20).map(([id, r]) => `
                            <tr><td>${esc(id.slice(0, 8))}</td><td>${esc(r.model || '-')}</td>
                            <td class="n">${r.charCount ? Math.round(r.charTotal / r.charCount).toLocaleString() : '-'}</td>
                            <td class="n">${r.charCount || 0}</td></tr>`).join('')}
                       </table>`}
            </div>

            <div class="cds-row">
                <input type="checkbox" id="cds-hudchk" ${cfg.hud ? 'checked' : ''}>
                <label for="cds-hudchk">채팅 화면에 작은 표시 띄우기</label>
            </div>
            <div class="cds-row">
                <input type="checkbox" id="cds-hoverchk" ${cfg.hover ? 'checked' : ''}>
                <label for="cds-hoverchk">메시지에 마우스 올리면 글자수 툴팁</label>
            </div>
            <button type="button" class="cds-btn" id="cds-export">기록 복사 (CSV)</button>
            <button type="button" class="cds-btn" id="cds-reset">기록 초기화</button>
            <button type="button" class="cds-btn" id="cds-close">닫기</button>

            <div class="cds-note">
                화자 구분은 케덕이 메시지에 쓰는 색 변수(--color-char-message / --color-desc-message)로 판별합니다.
                "분류 불명"이 많이 잡히면 알려주세요. 모델 이름은 모델 선택창의 슬러그와 표시명에서 읽습니다.
            </div>
        `;

        panel.querySelector('#cds-close').addEventListener('click', () => openPanel(false));
        panel.querySelector('#cds-hudchk').addEventListener('change', e => {
            cfg.hud = e.target.checked; GM_setValue(CFG_KEY, cfg); renderHud();
        });
        panel.querySelector('#cds-hoverchk').addEventListener('change', e => {
            cfg.hover = e.target.checked; GM_setValue(CFG_KEY, cfg);
            if (!cfg.hover && tip) tip.style.display = 'none';
        });
        panel.querySelector('#cds-reset').addEventListener('click', () => {
            log = []; rooms = {};
            GM_setValue(LOG_KEY, log); GM_setValue(ROOM_KEY, rooms);
            renderPanel(); renderHud();
        });
        panel.querySelector('#cds-export').addEventListener('click', () => {
            const rows = ['시각,방,모델,화자,글자수'];
            log.forEach(x => rows.push(`${new Date(x.ts).toISOString()},${x.room},"${x.model}",${x.role},${x.chars}`));
            rows.push('');
            rows.push('현재 방 메시지 목록');
            rows.push('순번,화자,글자수');
            st.msgs.forEach((m, i) => rows.push(`${i + 1},${m.role === 'char' ? '캐릭터' : '나'},${m.chars}`));
            copy(rows.join('\n'));
        });
    }

    function copy(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        ta.remove();
    }

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function start() {
        build();
        setupHover();
        cdAddLauncher(CD_SLOT, '📊', '글자수 · 모델 기록', '#ff9f43', () => openPanel());

        renderHud();
        setInterval(tick, 900);
        setInterval(() => { if (cfg.hud) renderHud(); }, 4000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
