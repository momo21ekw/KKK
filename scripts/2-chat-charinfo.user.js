// ==UserScript==
// @name         케덕 2. 채팅방 캐릭터 가이드라인
// @namespace    caveduck-manager
// @version      1.1
// @description  채팅 중에 캐릭터 정보 / 세계관 / 크리에이터 코멘트를 옆 패널에서 탭으로 넘겨봅니다. 채팅방별로 캐릭터 링크를 한 번 넣어두면 계속 기억하고, 내용은 캐시해서 다음부터 즉시 뜹니다.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const ROOMS_KEY = 'cdc_rooms';    // { roomId: {url, name} }
    const CACHE_KEY = 'cdc_cache';    // { url: {ts, name, sections:[{label, html}]} }
    const CFG_KEY = 'cdc_cfg';

    let rooms = GM_getValue(ROOMS_KEY, {});
    let cache = GM_getValue(CACHE_KEY, {});
    let cfg = { side: 'left', width: 380, open: false, ...GM_getValue(CFG_KEY, {}) };

    const MAX_CACHED_CHARS = 20;      // 캐시에 보관할 캐릭터 수
    const MAX_HTML = 120000;          // 섹션 하나당 보관 상한

    function isChatRoom() { return /\/talk\//.test(location.pathname); }
    function roomId() {
        const m = location.pathname.match(/\/talk\/([A-Za-z0-9-]{6,})/);
        return m ? m[1] : null;
    }

    /* ===================== 공용 런처 독 =====================
       스크립트를 몇 개 깔든 버튼이 한 줄로, 항상 같은 순서로 놓이게 한다. */
    const CD_SLOT = 2;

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

    /* ===================== 스타일 ===================== */
    GM_addStyle(`
        #cdc-panel {
            position:fixed; top:0; bottom:0; width:380px; max-width:96vw; z-index:2147481000;
            background:#15151a; color:#e6e6e6; display:none; flex-direction:column;
            box-shadow:0 0 30px rgba(0,0,0,.6); font-size:13px; box-sizing:border-box;
        }
        #cdc-panel.on { display:flex; }
        #cdc-panel.left { left:0; border-right:1px solid #2a2a33; }
        #cdc-panel.right { right:40px; border-left:1px solid #2a2a33; }

        #cdc-grip { position:absolute; top:0; bottom:0; width:7px; cursor:ew-resize; z-index:3; }
        #cdc-panel.left #cdc-grip { right:-3px; }
        #cdc-panel.right #cdc-grip { left:-3px; }
        #cdc-grip:hover { background:rgba(90,190,255,.3); }

        /* 상단 1차 탭 */
        .cdc-top { display:flex; border-bottom:1px solid #26262f; flex-shrink:0; }
        .cdc-top button {
            flex:1; padding:13px 6px; border:none; background:transparent; cursor:pointer;
            color:#8a8a95; font-size:13px; font-weight:bold; border-bottom:2px solid transparent;
        }
        .cdc-top button.on { color:#fff; border-bottom-color:#5abeff; }

        .cdc-head { display:flex; align-items:center; gap:8px; padding:9px 12px; border-bottom:1px solid #22222a; flex-shrink:0; }
        .cdc-name { font-size:12.5px; color:#ddd; font-weight:bold; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .cdc-mini { border:1px solid #33333f; background:#1e1e26; color:#aaa; border-radius:6px;
            font-size:11px; padding:4px 8px; cursor:pointer; }
        .cdc-mini:hover { color:#fff; border-color:#5abeff; }

        /* 2차 탭 - 좌우 화살표로 넘기는 가로 스트립 */
        .cdc-sub { display:flex; align-items:center; gap:2px; border-bottom:1px solid #22222a; flex-shrink:0; padding:0 2px; }
        .cdc-arrow { border:none; background:transparent; color:#777; cursor:pointer; font-size:13px; padding:6px 4px; flex-shrink:0; }
        .cdc-arrow:hover { color:#fff; }
        .cdc-strip { display:flex; gap:4px; overflow-x:auto; scrollbar-width:none; padding:6px 0; flex:1; }
        .cdc-strip::-webkit-scrollbar { display:none; }
        .cdc-strip button {
            border:none; background:transparent; color:#8a8a95; font-size:12px; font-weight:bold;
            padding:5px 9px; border-bottom:2px solid transparent; cursor:pointer; white-space:nowrap;
        }
        .cdc-strip button.on { color:#fff; border-bottom-color:#111; box-shadow:inset 0 -2px 0 #5abeff; }

        .cdc-body { flex:1; overflow-y:auto; padding:14px; line-height:1.75; word-break:break-word; }
        .cdc-body img { max-width:100%; height:auto; }
        .cdc-body table { max-width:100%; }
        .cdc-empty { color:#888; text-align:center; padding:26px 12px; line-height:1.8; font-size:12.5px; }
        .cdc-field input { width:100%; box-sizing:border-box; padding:9px 11px; margin-top:8px;
            background:#1e1e24; border:1px solid #45454f; border-radius:7px; color:#fff; font-size:12.5px; outline:none; }
        .cdc-field input:focus { border-color:#5abeff; }
        .cdc-field textarea { width:100%; box-sizing:border-box; height:120px; margin-top:8px; padding:9px;
            background:#1e1e24; border:1px solid #45454f; border-radius:7px; color:#fff; font-size:11.5px;
            font-family:monospace; outline:none; resize:vertical; }
        .cdc-btn { width:100%; padding:9px; margin-top:8px; border:none; border-radius:7px;
            font-size:12.5px; font-weight:bold; cursor:pointer; background:#5abeff; color:#06121c; }
        .cdc-btn.sub { background:#282832; color:#ddd; }
        .cdc-step { font-size:11.5px; line-height:1.7; color:#999; margin-top:10px; }
        .cdc-list-item { display:flex; align-items:center; gap:8px; padding:9px 4px; border-bottom:1px solid #22222a; }
        .cdc-list-item span { flex:1; font-size:12px; color:#ddd; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    `);

    /* ===================== 상태 ===================== */
    let sections = [];
    let activeSub = 0;
    let currentUrl = null;
    let currentName = '';

    /* ===================== 패널 ===================== */
    let panel, elName, elStrip, elBody, elSub;

    function build() {
        panel = document.createElement('div');
        panel.id = 'cdc-panel';
        panel.className = cfg.side;
        panel.style.width = cfg.width + 'px';
        panel.innerHTML = `
            <div id="cdc-grip"></div>
            <div class="cdc-top">
                <button data-t="guide" class="on">캐릭터 가이드라인</button>
                <button data-t="list">저장한 캐릭터</button>
            </div>
            <div id="cdc-guide" style="display:flex; flex-direction:column; flex:1; min-height:0;">
                <div class="cdc-head">
                    <span class="cdc-name" id="cdc-name">캐릭터 미지정</span>
                    <button class="cdc-mini" id="cdc-reload" title="다시 불러오기">↻</button>
                    <button class="cdc-mini" id="cdc-edit" title="링크 다시 넣기">링크</button>
                    <button class="cdc-mini" id="cdc-flip" title="좌우 전환">⇄</button>
                    <button class="cdc-mini" id="cdc-close" title="닫기">✕</button>
                </div>
                <div class="cdc-sub" id="cdc-sub">
                    <button class="cdc-arrow" id="cdc-prev">◀</button>
                    <div class="cdc-strip" id="cdc-strip"></div>
                    <button class="cdc-arrow" id="cdc-next">▶</button>
                </div>
                <div class="cdc-body" id="cdc-body"></div>
            </div>
            <div id="cdc-list" style="display:none; flex:1; overflow-y:auto; padding:12px;"></div>
        `;
        document.body.appendChild(panel);

        // 우리 패널 클릭이 케덕 모달의 "바깥 클릭"으로 오인되지 않게 전파 차단
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            panel.addEventListener(t, e => e.stopPropagation()));

        elName = panel.querySelector('#cdc-name');
        elStrip = panel.querySelector('#cdc-strip');
        elBody = panel.querySelector('#cdc-body');
        elSub = panel.querySelector('#cdc-sub');

        panel.querySelectorAll('.cdc-top button').forEach(b => {
            b.addEventListener('click', () => {
                panel.querySelectorAll('.cdc-top button').forEach(x => x.classList.remove('on'));
                b.classList.add('on');
                const guide = b.dataset.t === 'guide';
                panel.querySelector('#cdc-guide').style.display = guide ? 'flex' : 'none';
                panel.querySelector('#cdc-list').style.display = guide ? 'none' : 'block';
                if (!guide) renderSavedList();
            });
        });

        panel.querySelector('#cdc-close').addEventListener('click', () => toggle(false));
        panel.querySelector('#cdc-edit').addEventListener('click', () => askUrl(true));
        panel.querySelector('#cdc-reload').addEventListener('click', () => {
            if (currentUrl) load(currentUrl, true);
            else askUrl(true);
        });
        panel.querySelector('#cdc-flip').addEventListener('click', () => {
            cfg.side = cfg.side === 'left' ? 'right' : 'left';
            panel.className = cfg.side + ' on';
            GM_setValue(CFG_KEY, cfg);
        });
        panel.querySelector('#cdc-prev').addEventListener('click', () => elStrip.scrollBy({ left: -140, behavior: 'smooth' }));
        panel.querySelector('#cdc-next').addEventListener('click', () => elStrip.scrollBy({ left: 140, behavior: 'smooth' }));

        // 너비 드래그
        const grip = panel.querySelector('#cdc-grip');
        let resizing = false;
        grip.addEventListener('mousedown', e => { resizing = true; e.preventDefault(); document.body.style.userSelect = 'none'; });
        document.addEventListener('mousemove', e => {
            if (!resizing) return;
            const w = cfg.side === 'left' ? e.clientX : window.innerWidth - e.clientX;
            cfg.width = Math.max(260, Math.min(760, w));
            panel.style.width = cfg.width + 'px';
        });
        document.addEventListener('mouseup', () => {
            if (!resizing) return;
            resizing = false; document.body.style.userSelect = '';
            GM_setValue(CFG_KEY, cfg);
        });
    }

    function toggle(on) {
        const show = on === undefined ? !panel.classList.contains('on') : on;
        panel.classList.toggle('on', show);
        cfg.open = show;
        GM_setValue(CFG_KEY, cfg);
        // 패널을 오른쪽에 붙였을 때만 독을 왼쪽으로 밀어준다
        cdDockOffset(show && cfg.side === 'right' ? panel.offsetWidth : 0);
        if (show) openForCurrentRoom();
    }

    /* ===================== 링크 입력 ===================== */
    function askUrl(force) {
        const id = roomId();
        const saved = id && rooms[id] ? rooms[id].url : '';
        elSub.style.display = 'none';
        elBody.innerHTML = `
            <div class="cdc-empty">
                채팅방마다 캐릭터를 자동으로 알아내는 건 케덕 화면만으로는 안 됩니다.<br>
                <b>캐릭터 페이지 링크를 한 번만</b> 넣어주세요. 이 채팅방은 계속 기억합니다.
            </div>
            <div class="cdc-field">
                <input type="text" id="cdc-url" placeholder="https://caveduck.io/ko/characters/... 또는 UUID" value="${saved ? String(saved).replace(/"/g, '&quot;') : ''}">
                <button type="button" class="cdc-btn" id="cdc-go">이 링크로 불러오기</button>
                <div class="cdc-step">캐릭터 페이지는 채팅 화면 상단의 캐릭터 이름/썸네일을 누르면 열립니다. 그 주소를 복사해서 붙여넣으세요.</div>
                <button type="button" class="cdc-btn sub" id="cdc-manual">HTML을 직접 붙여넣기</button>
            </div>
        `;
        elBody.querySelector('#cdc-go').addEventListener('click', () => {
            const raw = elBody.querySelector('#cdc-url').value.trim();
            if (!raw) return;
            const url = normalizeUrl(raw);
            if (id) { rooms[id] = { url, name: rooms[id]?.name || '' }; GM_setValue(ROOMS_KEY, rooms); }
            load(url, true);
        });
        elBody.querySelector('#cdc-manual').addEventListener('click', () => manualPaste());
    }

    function manualPaste() {
        elBody.innerHTML = `
            <div class="cdc-empty">
                링크로 안 될 때를 위한 수동 경로입니다.<br>
                캐릭터 페이지에서 세계관 / 코멘트 내용을 복사해 그대로 붙여넣으세요. HTML도 됩니다.
            </div>
            <div class="cdc-field">
                <input type="text" id="cdc-mtitle" placeholder="탭 이름 (예: 세계관)">
                <textarea id="cdc-mhtml" placeholder="여기에 붙여넣기"></textarea>
                <button type="button" class="cdc-btn" id="cdc-msave">이 내용으로 탭 만들기</button>
            </div>
        `;
        elBody.querySelector('#cdc-msave').addEventListener('click', () => {
            const label = elBody.querySelector('#cdc-mtitle').value.trim() || '메모';
            const html = elBody.querySelector('#cdc-mhtml').value;
            if (!html.trim()) return;
            const id = roomId();
            const key = currentUrl || ('manual:' + (id || 'unknown'));
            const prev = cache[key]?.sections || [];
            sections = prev.concat([{ label, html: html.slice(0, MAX_HTML) }]);
            currentUrl = key;
            currentName = cache[key]?.name || '직접 입력';
            cache[key] = { ts: Date.now(), name: currentName, sections };
            trimCache();
            GM_setValue(CACHE_KEY, cache);
            if (id) { rooms[id] = { url: key, name: currentName }; GM_setValue(ROOMS_KEY, rooms); }
            renderSections();
        });
    }

    function normalizeUrl(raw) {
        if (/^https?:\/\//i.test(raw)) return raw;
        if (raw.startsWith('/')) return location.origin + raw;
        return `${location.origin}/ko/characters/${raw}`;
    }

    /* ===================== 불러오기 =====================
       API를 건드리지 않는다. 케덕은 클라이언트 렌더링이라 HTML만 받으면 본문이 비어 있으므로,
       같은 오리진 숨김 iframe에 실제로 페이지를 띄우고 렌더가 끝난 DOM에서 긁어온다. */
    function load(url, force) {
        currentUrl = url;
        const hit = cache[url];
        if (hit && !force) {
            sections = hit.sections;
            currentName = hit.name || '';
            renderSections();
            return;
        }

        elSub.style.display = 'none';
        elBody.innerHTML = `<div class="cdc-empty">캐릭터 페이지를 띄워서 읽는 중...<br><span style="font-size:11px;">최대 10초</span></div>`;

        renderViaIframe(url).then(res => {
            if (res.error) {
                elBody.innerHTML = `<div class="cdc-empty">읽지 못했습니다.<br><b>${esc(res.error)}</b></div>`
                    + `<div class="cdc-field"><button type="button" class="cdc-btn" id="cdc-retry">링크 다시 넣기</button>`
                    + `<button type="button" class="cdc-btn sub" id="cdc-mp">HTML 직접 붙여넣기</button></div>`;
                elBody.querySelector('#cdc-retry').addEventListener('click', () => askUrl(true));
                elBody.querySelector('#cdc-mp').addEventListener('click', () => manualPaste());
                return;
            }
            sections = res.sections;
            currentName = res.name || '';
            cache[url] = { ts: Date.now(), name: currentName, sections };
            trimCache();
            GM_setValue(CACHE_KEY, cache);

            const id = roomId();
            if (id) { rooms[id] = { url, name: currentName }; GM_setValue(ROOMS_KEY, rooms); }
            renderSections();
        });
    }

    function renderViaIframe(url) {
        return new Promise(resolve => {
            let done = false, poll = null;
            const ifr = document.createElement('iframe');
            ifr.setAttribute('aria-hidden', 'true');
            ifr.style.cssText = 'position:fixed; left:-10000px; top:0; width:1100px; height:1000px; border:0; visibility:hidden;';

            const finish = (v) => {
                if (done) return;
                done = true;
                if (poll) clearInterval(poll);
                try { ifr.remove(); } catch (e) {}
                resolve(v);
            };

            ifr.addEventListener('load', () => {
                let n = 0;
                poll = setInterval(() => {
                    n++;
                    let doc;
                    try { doc = ifr.contentDocument; } catch (e) { finish({ error: '같은 사이트인데도 접근이 차단됨' }); return; }
                    if (!doc || !doc.body) { if (n > 18) finish({ error: '문서를 읽을 수 없음' }); return; }

                    const found = extract(doc);
                    if (found.sections.length) { finish(found); return; }
                    if (n >= 18) finish({ error: '렌더가 끝난 뒤에도 본문을 못 찾음 (링크가 캐릭터 페이지인지 확인)' });
                }, 500);
            });
            ifr.addEventListener('error', () => finish({ error: '페이지 로드 실패' }));
            setTimeout(() => finish({ error: '시간 초과' }), 11000);

            document.body.appendChild(ifr);
            ifr.src = url;
        });
    }

    // 렌더된 캐릭터 페이지에서 섹션을 뽑는다. 세계관 HTML 디자인을 그대로 보기 위해 innerHTML을 유지한다.
    function extract(doc) {
        const name = (doc.querySelector('h1, h2, .font-bold')?.textContent || '').trim().slice(0, 40);
        const out = [];

        const mdList = Array.from(doc.querySelectorAll('.markdown-body'));
        mdList.forEach((el, i) => {
            const html = el.innerHTML;
            if (!html || !html.trim()) return;
            out.push({ label: labelBefore(el) || `정보 ${i + 1}`, html: html.slice(0, MAX_HTML) });
        });

        if (!out.length) {
            // 클래스명에 의존하지 않는 대체 경로: 긴 본문을 가진 말단 블록들
            const cands = [];
            doc.querySelectorAll('div, section, article').forEach(el => {
                const t = (el.textContent || '').trim();
                if (t.length < 200) return;
                if (el.querySelectorAll('div, section, article').length > 8) return;
                cands.push(el);
            });
            cands.filter(c => !cands.some(o => o !== c && c.contains(o)))
                .sort((a, b) => b.textContent.length - a.textContent.length)
                .slice(0, 6)
                .forEach((el, i) => out.push({ label: labelBefore(el) || `본문 ${i + 1}`, html: el.innerHTML.slice(0, MAX_HTML) }));
        }
        return { sections: out, name };
    }

    function labelBefore(el) {
        let cur = el.previousElementSibling, hop = 0;
        while (cur && hop < 4) {
            const t = (cur.textContent || '').trim();
            if (t && t.length <= 18) return t;
            cur = cur.previousElementSibling; hop++;
        }
        const h = el.closest('section, div')?.querySelector('h1, h2, h3, h4');
        return h ? h.textContent.trim().slice(0, 18) : null;
    }

    function trimCache() {
        const keys = Object.keys(cache);
        if (keys.length <= MAX_CACHED_CHARS) return;
        keys.sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0));
        keys.slice(0, keys.length - MAX_CACHED_CHARS).forEach(k => delete cache[k]);
    }

    /* ===================== 렌더 ===================== */
    function renderSections() {
        elName.textContent = currentName || '캐릭터 정보';
        elSub.style.display = 'flex';
        elStrip.innerHTML = '';

        if (!sections.length) { askUrl(); return; }
        if (activeSub >= sections.length) activeSub = 0;

        sections.forEach((s, i) => {
            const b = document.createElement('button');
            b.textContent = s.label;
            b.className = i === activeSub ? 'on' : '';
            b.addEventListener('click', () => { activeSub = i; renderSections(); });
            elStrip.appendChild(b);
        });

        elBody.innerHTML = sections[activeSub].html;
    }

    function renderSavedList() {
        const wrap = panel.querySelector('#cdc-list');
        const entries = Object.entries(rooms);
        if (!entries.length) {
            wrap.innerHTML = `<div class="cdc-empty">저장된 채팅방이 없습니다.<br>가이드라인 탭에서 링크를 한 번 넣으면 여기 쌓입니다.</div>`;
            return;
        }
        wrap.innerHTML = '';
        entries.reverse().forEach(([id, info]) => {
            const row = document.createElement('div');
            row.className = 'cdc-list-item';
            row.innerHTML = `<span></span>
                <button class="cdc-mini" data-a="open">열기</button>
                <button class="cdc-mini" data-a="del">✕</button>`;
            row.querySelector('span').textContent = (info.name || '(이름 없음)') + ' · ' + id.slice(0, 8);
            row.querySelector('[data-a=open]').addEventListener('click', () => {
                panel.querySelector('.cdc-top button[data-t=guide]').click();
                load(info.url, false);
            });
            row.querySelector('[data-a=del]').addEventListener('click', () => {
                delete rooms[id]; GM_setValue(ROOMS_KEY, rooms); renderSavedList();
            });
            wrap.appendChild(row);
        });
    }

    function openForCurrentRoom() {
        const id = roomId();
        if (id && rooms[id]) load(rooms[id].url, false);
        else askUrl();
    }

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    /* ===================== 구동 ===================== */
    function start() {
        if (!isChatRoom()) return;   // 채팅방에서만 뜬다. 목록 페이지에서는 아무것도 하지 않는다.
        build();
        cdAddLauncher(CD_SLOT, '📖', '캐릭터 가이드라인', '#5abeff', () => toggle());
        if (cfg.open) toggle(true);

        // SPA 라우팅으로 다른 채팅방으로 이동하면 그 방의 캐릭터로 갈아탄다
        let lastPath = location.pathname;
        setInterval(() => {
            if (location.pathname === lastPath) return;
            lastPath = location.pathname;
            if (!isChatRoom()) { panel.classList.remove('on'); return; }
            if (panel.classList.contains('on')) openForCurrentRoom();
        }, 800);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
