// ==UserScript==
// @name         케덕 1. 메인 필터 (태그 강조/블라인드/제작자 차단)
// @namespace    caveduck-manager
// @version      1.0
// @description  캐릭터 목록에서 선호 태그 강조, 불호 태그 블라인드, 제작자 차단. 카드에서 바로 차단 버튼. 케이브덕 "숨김/차단 관리" 창을 열어 넘기기만 하면 목록을 무클릭으로 주워 모읍니다.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const KEY = 'cdm_config';
    const HARVEST_KEY = 'cdm_harvested';

    const defaults = {
        hideBanner: false,
        preferTags: '',
        blockedTags: '',
        blockedCreators: '',
        preferBroad: false,
        blockedBroad: false,
        blindOpacity: 50,
        autoHarvest: true
    };

    let cfg = { ...defaults, ...GM_getValue(KEY, {}) };
    let harvested = GM_getValue(HARVEST_KEY, []);
    let stats = { total: 0, blind: 0, hot: 0, hidden: 0 };
    let chipRender = {};

    /* ===================== 공용 런처 독 =====================
       스크립트를 몇 개 깔든 버튼이 한 줄로, 항상 같은 순서로 놓이게 한다.
       slot 번호가 작은 것이 위. 실행 순서와 무관하게 매번 재정렬한다. */
    const CD_SLOT = 1;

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
        cdOverlapWatch(dock);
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

    // 이전 버전은 role=dialog 가 문서에 하나라도 있으면 독을 숨겼다.
    // 케덕은 Radix UI를 써서 "닫힌" 모달도 DOM에 남겨두기 때문에,
    // 메인 화면에서 독이 아예 안 보이는 원인이었다. (실제로 보고된 증상)
    // 이제는 화면에 실제로 보이고 독과 좌표까지 겹치는 경우에만 비켜준다.
    function cdOverlapWatch(dock) {
        setInterval(() => {
            const r = dock.getBoundingClientRect();
            let hide = false;
            document.querySelectorAll('[role="dialog"], [role="menu"], [aria-modal="true"]').forEach(m => {
                if (hide) return;
                if (m.id && m.id.indexOf('cd') === 0) return;
                if (m.closest('#cd-dock')) return;
                const state = m.getAttribute('data-state');
                if (state && state !== 'open') return;
                const mr = m.getBoundingClientRect();
                if (mr.width < 24 || mr.height < 24) return;
                if (mr.right > r.left && mr.left < r.right && mr.bottom > r.top && mr.top < r.bottom) hide = true;
            });
            dock.style.opacity = hide ? '0' : '1';
            dock.style.pointerEvents = hide ? 'none' : 'auto';
        }, 500);
    }

    function cdAddLauncher(slot, label, title, color, onClick) {
        const dock = cdDock();
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.title = title;
        b.dataset.slot = String(slot);
        b.style.cssText = 'width:32px; height:32px; border:none; border-radius:9px 0 0 9px; cursor:pointer;' +
            'background:' + color + '; color:#111; font-size:14px; line-height:1; flex:0 0 auto; position:relative;' +
            'box-shadow:-2px 2px 7px rgba(0,0,0,.5);';
        b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
        dock.appendChild(b);
        Array.from(dock.children)
            .sort((x, y) => (+x.dataset.slot || 99) - (+y.dataset.slot || 99))
            .forEach(el => dock.appendChild(el));
        return b;
    }

    // 패널이 열리면 독을 패널 왼쪽으로 밀어서 버튼이 패널에 겹치지 않게 한다.
    function cdDockOffset(px) {
        cdDock().style.right = (px || 0) + 'px';
    }

    /* ===================== 스타일 ===================== */
    GM_addStyle(`
        #cdm-panel {
            display:none; position:fixed; top:0; right:0; bottom:0; width:400px; max-width:94vw;
            background:#111115; color:#eee; z-index:2147482000; box-sizing:border-box;
            border-left:1px solid #2a2a35; box-shadow:-10px 0 40px rgba(0,0,0,.7);
            overflow-y:auto; padding:20px; font-size:13px;
        }
        /* 어두운 오버레이를 아예 두지 않는다. 패널이 떠 있어도 케덕을 그대로 조작할 수 있어야 한다. */
        #cdm-panel h3 { font-size:16px; margin:0 0 16px; color:#fff; border-left:4px solid #FFD700; padding-left:10px; }
        .cdm-sec { font-size:12.5px; color:#FFD700; font-weight:bold; margin:20px 0 10px; border-bottom:1px solid #22222b; padding-bottom:6px; }
        .cdm-row { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
        .cdm-row input[type=checkbox] { width:16px; height:16px; accent-color:#FFD700; }
        .cdm-row label { font-size:12.5px; color:#ddd; cursor:pointer; }
        .cdm-help { font-size:11px; color:#888; line-height:1.55; display:block; margin-top:5px; }
        .cdm-chipbox { display:flex; flex-wrap:wrap; gap:5px; align-items:center; min-height:40px;
            background:#1e1e24; border:1px solid #4a4a5a; border-radius:8px; padding:7px 9px; }
        .cdm-chipbox input { flex:1 1 70px; min-width:70px; border:none; background:transparent; color:#fff; outline:none; font-size:12.5px; }
        .cdm-chip { display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:bold;
            padding:3px 5px 3px 9px; border-radius:999px; white-space:nowrap;
            background:rgba(255,215,0,.12); border:1px solid rgba(255,215,0,.35); color:#FFD700; }
        .cdm-chip.blk { background:rgba(79,172,254,.12); border-color:rgba(79,172,254,.35); color:#4facfe; }
        .cdm-x { cursor:pointer; opacity:.7; }
        .cdm-x:hover { opacity:1; color:#fff; }
        .cdm-btn { width:100%; padding:9px; border:none; border-radius:8px; cursor:pointer; font-weight:bold; font-size:12.5px; margin-top:8px; }
        .cdm-btn.y { background:#FFD700; color:#111; }
        .cdm-btn.g { background:#282835; color:#eee; }
        #cdm-stat { background:#16161c; border:1px solid #2d2d3a; border-radius:8px; padding:12px; margin-top:16px; font-size:12px; line-height:1.9; }
        #cdm-stat b { color:#FFD700; }
        #cdm-harvest { background:#101015; border:1px solid #26262f; border-radius:8px; padding:9px;
            margin-top:8px; max-height:120px; overflow-y:auto; line-height:1.9; }
        .cdm-pill { display:inline-block; background:rgba(255,255,255,.06); border:1px solid #2f2f3a;
            border-radius:999px; padding:1px 7px; margin:2px; font-size:11px; color:#ccc; }
        .cdm-slider { display:flex; align-items:center; gap:10px; margin-top:8px; }
        .cdm-slider input { flex:1; accent-color:#FFD700; }

        /* 카드 상태 */
        .cdm-hot { background:rgba(255,215,0,.08)!important; outline:2.5px solid #FFD700!important;
            outline-offset:1px!important; border-radius:14px!important; }
        .cdm-blind { opacity:var(--cdm-op,.5)!important; transition:opacity .25s; }
        .cdm-blind img { filter:blur(16px) grayscale(50%)!important; }
        .cdm-blind:hover { opacity:.98!important; }
        .cdm-blind:hover img { filter:none!important; }
        .cdm-gone { display:none!important; }
        .cdm-tag { position:absolute!important; left:6px; bottom:6px; z-index:5; font-size:10px; font-weight:bold;
            padding:2px 7px; border-radius:5px; pointer-events:none; max-width:calc(100% - 12px);
            overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .cdm-tag.hot { background:rgba(255,215,0,.92); color:#111; }
        .cdm-tag.blk { background:rgba(79,172,254,.92); color:#0a1a2a; }

        /* 카드 위 즉시 차단 버튼 - 패널을 열지 않고 바로 제작자를 차단한다 */
        .cdm-ban {
            position:absolute!important; right:6px; top:6px; z-index:6; width:24px; height:24px;
            border:none; border-radius:6px; cursor:pointer; font-size:12px; line-height:1;
            background:rgba(20,20,26,.85); color:#ff6b6b; display:none;
        }
        .cdm-ban:hover { background:#ff4646; color:#fff; }
        .cdm-host:hover .cdm-ban { display:block; }

        /* 수집 진행 칩 - 케덕 모달을 가리지 않는 화면 하단에 뜬다 */
        #cdm-chip {
            position:fixed; left:50%; transform:translateX(-50%); bottom:22px;
            background:#16161c; border:1px solid #FFD700; border-radius:999px; color:#eee;
            padding:9px 16px; font-size:12.5px; z-index:2147483100; box-shadow:0 4px 18px rgba(0,0,0,.6);
            display:flex; align-items:center; gap:10px;
        }
        #cdm-chip button { border:none; border-radius:999px; padding:5px 11px; font-size:11.5px;
            font-weight:bold; cursor:pointer; background:#FFD700; color:#111; }
    `);

    /* ===================== 패널 ===================== */
    function buildPanel() {
        const p = document.createElement('div');
        p.id = 'cdm-panel';
        p.innerHTML = `
            <h3>메인 필터</h3>

            <div class="cdm-row">
                <input type="checkbox" id="cdm-banner" ${cfg.hideBanner ? 'checked' : ''}>
                <label for="cdm-banner">상단 대형 배너 · 섹션 제목 숨기기</label>
            </div>

            <div class="cdm-sec">선호 태그 강조</div>
            <div class="cdm-chipbox" id="cdm-box-pref"><input type="text" id="cdm-in-pref" placeholder="입력 후 Enter"></div>
            <div class="cdm-row" style="margin-top:7px;">
                <input type="checkbox" id="cdm-broad-pref" ${cfg.preferBroad ? 'checked' : ''}>
                <label for="cdm-broad-pref" style="font-size:11.5px;">부분일치까지 포괄 탐지</label>
            </div>

            <div class="cdm-sec">불호 태그 블라인드</div>
            <div class="cdm-chipbox" id="cdm-box-blk"><input type="text" id="cdm-in-blk" placeholder="입력 후 Enter"></div>
            <div class="cdm-row" style="margin-top:7px;">
                <input type="checkbox" id="cdm-broad-blk" ${cfg.blockedBroad ? 'checked' : ''}>
                <label for="cdm-broad-blk" style="font-size:11.5px;">부분일치까지 포괄 탐지</label>
            </div>
            <div class="cdm-slider">
                <span style="font-size:11px;color:#777;">연하게</span>
                <input type="range" id="cdm-op" min="5" max="100" value="${cfg.blindOpacity}">
                <span style="font-size:11px;color:#777;">진하게</span>
                <span id="cdm-op-v" style="font-family:monospace;color:#FFD700;">${cfg.blindOpacity}%</span>
            </div>

            <div class="cdm-sec">제작자 차단</div>
            <div class="cdm-chipbox" id="cdm-box-cre"><input type="text" id="cdm-in-cre" placeholder="@아이디 입력 후 Enter"></div>
            <span class="cdm-help"><b>패널을 열 필요 없이</b> 목록의 카드에 마우스를 올리면 우측 상단에 🚫 버튼이 뜹니다. 그걸 누르면 그 제작자가 바로 차단됩니다.</span>

            <div class="cdm-sec">케덕 숨김/차단 목록 가져오기</div>
            <div class="cdm-row">
                <input type="checkbox" id="cdm-auto" ${cfg.autoHarvest ? 'checked' : ''}>
                <label for="cdm-auto">관리 창이 열리면 자동으로 주워 모으기</label>
            </div>
            <span class="cdm-help">케덕 메뉴 → <b>차단 관리</b>를 열고 <b>1 2 3 4</b> 페이지를 눈으로 넘기기만 하세요. 화면 아래에 수집 칩이 떠서 몇 명 모였는지 알려주고, 거기서 바로 적용할 수 있습니다. <b>이 패널을 열지 않아도 됩니다.</b></span>
            <div id="cdm-harvest"></div>
            <button type="button" class="cdm-btn y" id="cdm-apply">⬇ 수집분을 차단 목록에 넣기</button>
            <button type="button" class="cdm-btn g" id="cdm-clear">수집 비우기</button>

            <div id="cdm-stat">불러오는 중...</div>
            <button type="button" class="cdm-btn g" id="cdm-close">닫기</button>
        `;
        document.body.appendChild(p);

        // 패널 클릭이 document까지 올라가면 케덕 모달이 "바깥 클릭"으로 판단해 닫힌다. 전파를 끊는다.
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            p.addEventListener(t, e => e.stopPropagation()));

        const q = (s) => p.querySelector(s);

        q('#cdm-close').addEventListener('click', () => { p.style.display = 'none'; cdDockOffset(0); });
        q('#cdm-banner').addEventListener('change', e => { cfg.hideBanner = e.target.checked; save(); });
        q('#cdm-broad-pref').addEventListener('change', e => { cfg.preferBroad = e.target.checked; save(); });
        q('#cdm-broad-blk').addEventListener('change', e => { cfg.blockedBroad = e.target.checked; save(); });
        q('#cdm-auto').addEventListener('change', e => { cfg.autoHarvest = e.target.checked; save(); });
        q('#cdm-op').addEventListener('input', e => {
            cfg.blindOpacity = +e.target.value;
            q('#cdm-op-v').textContent = cfg.blindOpacity + '%';
            document.documentElement.style.setProperty('--cdm-op', cfg.blindOpacity / 100);
            save();
        });
        q('#cdm-apply').addEventListener('click', () => applyHarvest());
        q('#cdm-clear').addEventListener('click', () => {
            harvested = []; GM_setValue(HARVEST_KEY, harvested); renderHarvest();
        });

        chips('cdm-box-pref', 'cdm-in-pref', 'preferTags', '');
        chips('cdm-box-blk', 'cdm-in-blk', 'blockedTags', 'blk');
        chips('cdm-box-cre', 'cdm-in-cre', 'blockedCreators', 'blk');

        document.documentElement.style.setProperty('--cdm-op', cfg.blindOpacity / 100);
        renderHarvest();
        return p;
    }

    function chips(boxId, inputId, key, extra) {
        const box = document.getElementById(boxId);
        const input = document.getElementById(inputId);
        const list = () => cfg[key].split(',').map(s => s.trim()).filter(Boolean);
        const set = (arr) => { cfg[key] = arr.join(', '); save(); draw(); };

        function draw() {
            box.querySelectorAll('.cdm-chip').forEach(c => c.remove());
            list().forEach((term, i) => {
                const c = document.createElement('span');
                c.className = 'cdm-chip' + (extra ? ' ' + extra : '');
                c.innerHTML = `<span></span><span class="cdm-x">✕</span>`;
                c.firstChild.textContent = term;
                c.querySelector('.cdm-x').addEventListener('click', () => set(list().filter((_, j) => j !== i)));
                box.insertBefore(c, input);
            });
        }
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const v = input.value.trim();
                if (v) { const a = list(); if (!a.includes(v)) { a.push(v); set(a); } input.value = ''; }
            } else if (e.key === 'Backspace' && !input.value) {
                const a = list(); if (a.length) { a.pop(); set(a); }
            }
        });
        chipRender[key] = draw;
        draw();
    }

    function save() {
        GM_setValue(KEY, cfg);
        schedule();
    }

    /* ===================== 카드 처리 ===================== */
    const handle = (s) => String(s || '').trim().replace(/^@+/, '').toLowerCase();
    const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    function matcher(list, broad) {
        if (broad) return (text) => list.filter(t => text.includes(t));
        const comp = list.map(t => ({ t, re: new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(t)}([^\\p{L}\\p{N}]|$)`, 'iu') }));
        return (text) => comp.filter(c => c.re.test(text)).map(c => c.t);
    }

    // 카드 파싱 결과는 dataset에 캐시한다. 목록이 길어도 매번 DOM을 다시 훑지 않도록.
    function parseCard(card) {
        if (card.dataset.cdmParsed === '1') {
            return { creator: card.dataset.cdmCreator || '', body: card.dataset.cdmBody || '' };
        }
        let creator = '';
        const ce = card.querySelector('.text-creator, .text-official-creator');
        if (ce) creator = ce.textContent.trim();
        if (!creator) {
            // 클래스명이 바뀌어도 살아남게: "@아이디" 형태 텍스트를 가진 요소를 찾는다
            for (const el of card.querySelectorAll('span, div, p')) {
                const t = (el.textContent || '').trim();
                if (/^@[A-Za-z0-9._-]{2,}$/.test(t)) { creator = t; break; }
            }
        }
        const titleEl = card.querySelector('.truncate.leading-tight.font-bold');
        const descEl = card.querySelector('.text-dgray-400.truncate.text-xs');
        let body = [titleEl, descEl].filter(Boolean).map(e => e.textContent.trim()).join(' ');
        if (!body) body = (card.textContent || '').replace(creator, '').trim().slice(0, 300);

        card.dataset.cdmParsed = '1';
        card.dataset.cdmCreator = creator;
        card.dataset.cdmBody = body.toLowerCase();
        return { creator, body: body.toLowerCase() };
    }

    function badge(card, kind, terms) {
        const old = card.querySelector('.cdm-tag');
        if (old) old.remove();
        if (!terms || !terms.length) return;
        const host = card.querySelector('[class*="aspect-"]') || card;
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
        const b = document.createElement('div');
        b.className = 'cdm-tag ' + kind;
        b.textContent = (kind === 'hot' ? '강조: ' : '차단: ') + terms.join(', ');
        host.appendChild(b);
    }

    function banButton(card, creator) {
        if (!creator || card.querySelector('.cdm-ban')) return;
        const host = card.querySelector('[class*="aspect-"]') || card;
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
        host.classList.add('cdm-host');

        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cdm-ban';
        b.textContent = '🚫';
        b.title = `${creator} 제작자 차단`;
        b.addEventListener('click', (e) => {
            e.preventDefault(); e.stopPropagation();
            const arr = cfg.blockedCreators.split(',').map(s => s.trim()).filter(Boolean);
            const h = handle(creator);
            if (!arr.some(x => handle(x) === h)) arr.push(h);
            cfg.blockedCreators = arr.join(', ');
            GM_setValue(KEY, cfg);
            if (chipRender.blockedCreators) chipRender.blockedCreators();
            toast(`${creator} 차단됨`);
            schedule();
        });
        host.appendChild(b);
    }

    function apply() {
        const pref = cfg.preferTags.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        const blk = cfg.blockedTags.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        // 저장값과 카드 표기 모두 @를 떼고 비교한다. (@zzazang 저장 / 카드는 zzazang 표기라 예전엔 절대 안 맞았음)
        const cre = cfg.blockedCreators.split(',').map(handle).filter(Boolean);

        const mPref = matcher(pref, cfg.preferBroad);
        const mBlk = matcher(blk, cfg.blockedBroad);
        stats = { total: 0, blind: 0, hot: 0, hidden: 0 };

        document.querySelectorAll('[class*="banner" i], [class*="swiper" i]').forEach(b => {
            if (b.closest('#cdm-panel, #cd-dock')) return;
            b.style.setProperty('display', cfg.hideBanner ? 'none' : '', 'important');
        });
        document.querySelectorAll('h3.mb-4.truncate.text-lg.font-semibold').forEach(h => {
            h.style.setProperty('display', cfg.hideBanner ? 'none' : '', 'important');
        });

        document.querySelectorAll('a[href*="/character/"], a[href*="/characters/"]').forEach(card => {
            if (card.closest('#cdm-panel, #cd-dock')) return;
            stats.total++;

            card.classList.remove('cdm-hot', 'cdm-blind', 'cdm-gone');
            const { creator, body } = parseCard(card);
            banButton(card, creator);

            if (cre.length) {
                const h = handle(creator);
                if (h && cre.some(c => h === c || h.includes(c))) {
                    card.classList.add('cdm-gone');
                    stats.hidden++;
                    return;
                }
            }
            if (blk.length) {
                const hit = mBlk(body);
                if (hit.length) {
                    card.classList.add('cdm-blind');
                    badge(card, 'blk', hit);
                    stats.blind++;
                    return;
                }
            }
            if (pref.length) {
                const hit = mPref(body);
                if (hit.length) {
                    card.classList.add('cdm-hot');
                    badge(card, 'hot', hit);
                    stats.hot++;
                    return;
                }
            }
            badge(card, 'hot', null);
        });

        const s = document.getElementById('cdm-stat');
        if (s) s.innerHTML = `카드 <b>${stats.total}</b>개 · 강조 <b style="color:#FFD700">${stats.hot}</b>
            · 블라인드 <b style="color:#4facfe">${stats.blind}</b> · 제작자 숨김 <b style="color:#ff4646">${stats.hidden}</b>`;
    }

    /* ===================== 숨김/차단 목록 무클릭 수집 ===================== */
    // API를 건드리지 않는다. 화면에 보이는 @아이디를 정규식으로 줍기만 한다.
    let lastSig = '';

    // 모달 탐색은 0.7초마다 돌기 때문에 무겁게 만들면 안 된다.
    // 그래서 role 속성이 있는 경우를 먼저 싸게 확인하고, 없으면
    // "body 직속 자식 수가 바뀌었을 때만" 한 번 더 깊이 훑는다.
    // (React 포털 모달은 body 자식으로 붙으므로 이 값이 신뢰할 수 있는 변화 신호다)
    let modalCache = { key: null, el: null };

    function looksLikeManageList(el) {
        const t = el.innerText || '';
        return t.includes('숨김') && t.includes('차단') && /@[A-Za-z0-9._-]{2,}/.test(t);
    }

    function findManageModal() {
        // 1) 표준 속성이 있는 경우 (가장 흔함)
        for (const el of document.querySelectorAll('[role="dialog"], [aria-modal="true"]')) {
            if (el.closest('#cdm-panel')) continue;
            if (looksLikeManageList(el)) return el;
        }

        // 2) 속성이 없는 커스텀 모달 대비 - body 자식 구성이 바뀐 순간에만 훑는다
        const key = document.body.children.length;
        if (modalCache.key === key) {
            if (modalCache.el && document.body.contains(modalCache.el) && looksLikeManageList(modalCache.el)) {
                return modalCache.el;
            }
            if (!modalCache.el) return null;
        }

        let found = null;
        for (const el of document.querySelectorAll('body > div, body > div > div')) {
            if (el.id === 'cdm-panel' || el.id === 'cd-dock' || el.closest('#cdm-panel')) continue;
            if (el.offsetHeight < 150) continue;
            if (looksLikeManageList(el)) { found = el; break; }
        }
        modalCache = { key, el: found };
        return found;
    }

    function harvestTick() {
        if (!cfg.autoHarvest) return;
        const modal = findManageModal();
        const chip = document.getElementById('cdm-chip');

        if (!modal) {
            if (chip) chip.style.display = 'none';
            lastSig = '';
            return;
        }

        const found = (modal.innerText.match(/@[A-Za-z0-9._-]{2,}/g) || []).map(handle);
        const sig = found.join('|');
        if (sig !== lastSig) {
            lastSig = sig;
            const set = new Set(harvested);
            let added = 0;
            found.forEach(h => { if (h && !set.has(h)) { set.add(h); harvested.push(h); added++; } });
            if (added) { GM_setValue(HARVEST_KEY, harvested); renderHarvest(); }
        }
        showChip(harvested.length);
    }

    function showChip(count) {
        let chip = document.getElementById('cdm-chip');
        if (!chip) {
            chip = document.createElement('div');
            chip.id = 'cdm-chip';
            chip.innerHTML = `<span id="cdm-chip-t"></span><button type="button" id="cdm-chip-b">차단 목록에 적용</button>`;
            document.body.appendChild(chip);
            // 이 칩을 눌러도 케덕 모달이 닫히지 않게 전파를 끊는다
            ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
                chip.addEventListener(t, e => e.stopPropagation()));
            chip.querySelector('#cdm-chip-b').addEventListener('click', () => applyHarvest(true));
        }
        chip.style.display = 'flex';
        chip.querySelector('#cdm-chip-t').textContent = `📥 숨김/차단 ${count}명 수집됨 (페이지를 넘기면 더 모입니다)`;
    }

    function renderHarvest() {
        const box = document.getElementById('cdm-harvest');
        if (!box) return;
        box.innerHTML = harvested.length
            ? harvested.map(h => `<span class="cdm-pill">@${h}</span>`).join('')
            : `<span style="color:#666;font-size:11px;">아직 없음. 케덕 메뉴 → 차단 관리를 열고 페이지를 넘겨보세요.</span>`;
    }

    function applyHarvest(notify) {
        const arr = cfg.blockedCreators.split(',').map(s => s.trim()).filter(Boolean);
        const set = new Set(arr.map(handle));
        let added = 0;
        harvested.forEach(h => { if (!set.has(h)) { set.add(h); arr.push(h); added++; } });
        cfg.blockedCreators = arr.join(', ');
        GM_setValue(KEY, cfg);
        if (chipRender.blockedCreators) chipRender.blockedCreators();
        apply();
        toast(added ? `제작자 ${added}명 차단 적용` : '이미 전부 적용되어 있습니다');
    }

    function toast(msg) {
        const old = document.getElementById('cdm-toast');
        if (old) old.remove();
        const t = document.createElement('div');
        t.id = 'cdm-toast';
        t.textContent = msg;
        t.style.cssText = `position:fixed; left:50%; transform:translateX(-50%); bottom:75px;
            background:#FFD700; color:#111; padding:9px 18px; border-radius:999px; font-size:12.5px;
            font-weight:bold; z-index:2147483200; box-shadow:0 4px 14px rgba(0,0,0,.5); pointer-events:none;`;
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 2000);
    }

    /* ===================== 구동 ===================== */
    let timer = null;
    function schedule() {
        if (timer) clearTimeout(timer);
        timer = setTimeout(apply, 200);
    }

    function start() {
        const panel = buildPanel();
        cdAddLauncher(CD_SLOT, '🎯', '메인 필터 — 태그 강조 / 제작자 차단', '#FFD700', () => {
            const on = panel.style.display === 'block';
            panel.style.display = on ? 'none' : 'block';
            cdDockOffset(on ? 0 : panel.offsetWidth);
        });

        apply();

        // 카드가 새로 붙을 때만 다시 계산. 채팅 스트리밍 같은 잡다한 변화에는 반응하지 않는다.
        let pending = false;
        new MutationObserver((muts) => {
            if (pending) return;
            for (const m of muts) {
                for (const n of m.addedNodes) {
                    if (n.nodeType !== 1) continue;
                    if (n.matches?.('a[href*="/character"]') || n.querySelector?.('a[href*="/character"]')) {
                        pending = true;
                        setTimeout(() => { pending = false; apply(); }, 250);
                        return;
                    }
                }
            }
        }).observe(document.body, { childList: true, subtree: true });

        // 관리 창 감시는 가벼운 폴링으로 (DOM 옵저버보다 부하가 훨씬 적다)
        setInterval(harvestTick, 700);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
