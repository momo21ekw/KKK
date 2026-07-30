// ==UserScript==
// @name         케덕 0. 구조 진단 (일회용)
// @namespace    caveduck-manager
// @version      1.0
// @description  다른 스크립트들이 케덕 구조를 제대로 못 읽을 때 원인을 찾기 위한 진단 도구. 필요한 마크업 구조만 뽑아서 리포트로 만듭니다. 채팅 내용 같은 실제 글자는 "«N자»" 로 치환해서 절대 담지 않습니다.
// @match        *://caveduck.io/*
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const CD_SLOT = 8;

    /* ===================== 런처 (다른 스크립트와 같은 독을 공유) ===================== */
    function cdDock() {
        let dock = document.getElementById('cd-dock');
        if (dock) return dock;
        dock = document.createElement('div');
        dock.id = 'cd-dock';
        let top = 28;
        try { const s = JSON.parse(localStorage.getItem('cd_dock_pos') || 'null'); if (s && s.top) top = s.top; } catch (e) {}
        dock.style.cssText = 'position:fixed; right:0; top:' + top + '%; z-index:2147483600;' +
            'display:flex; flex-direction:column; gap:3px; align-items:flex-end; padding:3px 0;';
        document.body.appendChild(dock);
        return dock;
    }

    function mount() {
        const dock = cdDock();
        if (dock.querySelector('button[data-slot="' + CD_SLOT + '"]')) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = '🩺';
        b.title = '구조 진단 리포트 만들기';
        b.dataset.slot = String(CD_SLOT);
        b.style.cssText = 'width:34px; height:34px; border:none; border-radius:9px 0 0 9px; cursor:pointer;' +
            'background:#ff5c8a; color:#fff; font-size:15px; line-height:1; flex:0 0 auto;' +
            'box-shadow:-2px 2px 8px rgba(0,0,0,.6); outline:1px solid rgba(255,255,255,.25);';
        b.addEventListener('click', (e) => { e.stopPropagation(); open(); });
        dock.appendChild(b);
        Array.from(dock.children)
            .sort((x, y) => (+x.dataset.slot || 99) - (+y.dataset.slot || 99))
            .forEach(el => dock.appendChild(el));
    }
    setInterval(mount, 1500);

    GM_addStyle(`
        #cdz-panel {
            display:none; position:fixed; inset:5% 5%; background:#0d0f13; color:#e6e9ef;
            z-index:2147483000; border:1px solid #2a2f38; border-radius:12px;
            box-shadow:0 10px 50px rgba(0,0,0,.8); flex-direction:column; padding:16px; font-size:13px;
        }
        #cdz-panel.on { display:flex; }
        #cdz-panel h3 { margin:0 0 10px; font-size:15px; color:#fff; }
        #cdz-out {
            flex:1; width:100%; box-sizing:border-box; background:#080a0d; color:#c9d1dc;
            border:1px solid #262b33; border-radius:8px; padding:10px; font-family:monospace;
            font-size:11px; line-height:1.5; resize:none; outline:none;
        }
        .cdz-row { display:flex; gap:8px; margin-top:10px; }
        .cdz-row button { flex:1; padding:10px; border:none; border-radius:8px; cursor:pointer;
            font-weight:bold; font-size:12.5px; }
        .cdz-go { background:#ff5c8a; color:#fff; }
        .cdz-sub { background:#232833; color:#cfd6e2; }
        .cdz-hint { font-size:11.5px; color:#7d8798; line-height:1.6; margin-bottom:8px; }
    `);

    let panel, out;

    function build() {
        panel = document.createElement('div');
        panel.id = 'cdz-panel';
        panel.innerHTML = `
            <h3>🩺 구조 진단</h3>
            <div class="cdz-hint">
                아래 내용을 <b>복사해서 그대로 보내주세요.</b> 실제 대화 글자는 담기지 않고
                <b>«123자»</b> 처럼 길이만 남습니다. 태그 이름·클래스·스타일 구조만 뽑습니다.<br>
                <b>메인 화면 / 채팅방 / 캐릭터 편집 화면</b> 에서 각각 한 번씩 눌러주시면 가장 정확합니다.
            </div>
            <textarea id="cdz-out" spellcheck="false"></textarea>
            <div class="cdz-row">
                <button class="cdz-go" id="cdz-copy">📋 전체 복사</button>
                <button class="cdz-sub" id="cdz-again">다시 수집</button>
                <button class="cdz-sub" id="cdz-close">닫기</button>
            </div>
        `;
        document.body.appendChild(panel);
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            panel.addEventListener(t, e => e.stopPropagation()));
        out = panel.querySelector('#cdz-out');
        panel.querySelector('#cdz-close').addEventListener('click', () => panel.classList.remove('on'));
        panel.querySelector('#cdz-again').addEventListener('click', () => { out.value = collect(); });
        panel.querySelector('#cdz-copy').addEventListener('click', () => {
            out.select();
            try { document.execCommand('copy'); alert('복사했습니다. 그대로 붙여넣어 주세요.'); }
            catch (e) { alert('복사 실패. 텍스트를 직접 선택해서 복사해주세요.'); }
        });
    }

    function open() {
        if (!panel) build();
        panel.classList.add('on');
        out.value = collect();
    }

    /* ===================== 내용은 지우고 구조만 남기기 ===================== */
    function skeleton(el, maxLen) {
        if (!el) return '(없음)';
        let clone;
        try { clone = el.cloneNode(true); } catch (e) { return '(복제 실패)'; }

        const walk = (node) => {
            for (const child of Array.from(node.childNodes)) {
                if (child.nodeType === 3) {
                    const n = (child.nodeValue || '').trim().length;
                    child.nodeValue = n ? '«' + n + '자»' : '';
                } else if (child.nodeType === 1) {
                    // 이미지 주소도 파일명만 남긴다
                    if (child.hasAttribute && child.hasAttribute('src')) {
                        const s = child.getAttribute('src') || '';
                        child.setAttribute('src', s.split('/').pop().slice(0, 40));
                    }
                    walk(child);
                }
            }
        };
        walk(clone);

        let html = clone.outerHTML.replace(/\s+/g, ' ');
        const lim = maxLen || 1200;
        return html.length > lim ? html.slice(0, lim) + ' …(' + html.length + '자 중 일부)' : html;
    }

    function cs(el, props) {
        const s = getComputedStyle(el);
        return props.map(p => p + ':' + s[p]).join(' · ');
    }

    /* ===================== 수집 ===================== */
    function collect() {
        const L = [];
        const add = (s) => L.push(s === undefined ? '' : s);
        const sec = (t) => { add(''); add('### ' + t); };

        add('===== 케덕 구조 진단 리포트 =====');
        add('시각: ' + new Date().toLocaleString());
        add('주소: ' + location.pathname + location.search);
        add('창 크기: ' + window.innerWidth + ' x ' + window.innerHeight + ' · DPR ' + window.devicePixelRatio);
        add('화면 종류: ' + (/\/talk\//.test(location.pathname) ? '채팅방'
            : /\/(creates?|edit)/.test(location.pathname) ? '제작/편집'
            : /\/characters?\//.test(location.pathname) ? '캐릭터 상세' : '목록/메인'));

        /* --- 1. 우리 버튼 줄 상태 (메인에서 안 보이는 문제 진단의 핵심) --- */
        sec('1. 버튼 줄(dock) 상태');
        const dock = document.getElementById('cd-dock');
        if (!dock) {
            add('dock 없음 ← 스크립트가 실행되지 않았거나 body 접근 실패');
        } else {
            add('dock 있음 · body 안에 있음: ' + document.body.contains(dock));
            add('style: ' + cs(dock, ['display', 'opacity', 'position', 'right', 'top', 'zIndex', 'pointerEvents', 'visibility', 'transform']));
            const r = dock.getBoundingClientRect();
            add('위치: top=' + Math.round(r.top) + ' left=' + Math.round(r.left) +
                ' w=' + Math.round(r.width) + ' h=' + Math.round(r.height));
            const inView = r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
            add('화면 안에 있음: ' + inView + (inView ? '' : '  ← 화면 밖으로 나가 있음'));
            const slots = Array.from(dock.querySelectorAll('button')).map(b => b.dataset.slot + ':' + b.textContent);
            add('버튼 목록: ' + (slots.join(', ') || '없음'));
            add('localStorage cd_dock_pos: ' + (localStorage.getItem('cd_dock_pos') || '없음'));

            // dock 위를 무엇이 덮고 있는지
            const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
            const topEl = document.elementFromPoint(cx, cy);
            add('dock 중앙 지점에서 잡히는 요소: ' + (topEl ? desc(topEl) : '없음'));
            add('  → 이게 우리 버튼이 아니면 다른 요소가 덮고 있는 것');
        }
        add('설치된 스크립트 패널: ' + ['cdm-panel', 'cdc-panel', 'cdn-panel', 'cda-panel', 'cds-panel', 'cdp-panel', 'cdg-panel']
            .filter(id => document.getElementById(id)).join(', ') || '(없음 - 패널은 클릭 시 생성되는 것도 있음)');

        /* --- 2. 가로 스크롤 가능한 줄 --- */
        sec('2. 가로로 넘치는 컨테이너 (가로 스크롤 대상 후보)');
        const rows = [];
        document.querySelectorAll('div, ul, section, main').forEach(el => {
            if (el.closest('#cd-dock, #cdz-panel')) return;
            const over = el.scrollWidth - el.clientWidth;
            if (over <= 24) return;
            const st = getComputedStyle(el);
            rows.push({ el, over, ox: st.overflowX, cards: el.querySelectorAll('a[href*="/character"]').length });
        });
        rows.sort((a, b) => b.cards - a.cards || b.over - a.over);
        if (!rows.length) {
            add('없음 ← 케덕이 overflow 스크롤이 아닌 다른 방식(transform 캐러셀 등)을 쓰는 것일 수 있음');
        } else {
            add('총 ' + rows.length + '개');
            rows.slice(0, 6).forEach((r, i) => {
                add((i + 1) + ') ' + desc(r.el));
                add('   넘침 ' + r.over + 'px · overflow-x:' + r.ox + ' · 안에 캐릭터 링크 ' + r.cards + '개');
                add('   부모 사슬: ' + chain(r.el, 3));
            });
        }

        /* --- 3. 캐릭터 카드 --- */
        sec('3. 캐릭터 카드 구조');
        const card = document.querySelector('a[href*="/character/"], a[href*="/characters/"]');
        if (!card) add('카드 없음 (목록 화면에서 다시 눌러주세요)');
        else {
            add('href 형태: ' + (card.getAttribute('href') || '').replace(/[0-9a-f-]{8,}/gi, '{id}'));
            add('카드 마크업:');
            add(skeleton(card, 1800));
        }

        /* --- 4. 채팅 메시지 --- */
        sec('4. 채팅 메시지 구조');
        const msgs = Array.from(document.querySelectorAll('div[class*="contain:paint"]'));
        add('contain:paint 블록 수: ' + msgs.length);
        if (msgs.length) {
            const withVar = msgs.filter(m => /--color-[a-z]+-message/.test(m.innerHTML));
            add('색 변수를 쓰는 블록: ' + withVar.length);
            const vars = new Set();
            msgs.forEach(m => (m.innerHTML.match(/--color-[a-z-]+/g) || []).forEach(v => vars.add(v)));
            add('발견된 색 변수: ' + (Array.from(vars).join(', ') || '없음'));
            add('');
            add('마지막 블록:');
            add(skeleton(msgs[msgs.length - 1], 900));
            if (msgs.length > 1) {
                add('');
                add('그 앞 블록:');
                add(skeleton(msgs[msgs.length - 2], 900));
            }
            add('');
            add('블록별 상위 구조 (누가 보낸 것인지 구분하는 단서):');
            msgs.slice(-4).forEach((m, i) => add('  ' + (i + 1) + ') ' + chain(m, 3)));
        } else {
            add('없음 (채팅방에서 다시 눌러주세요)');
        }

        /* --- 5. 모델 표시 --- */
        sec('5. 현재 모델 표시');
        const ta = document.querySelector('textarea[name="userInput"], form textarea, textarea');
        add('입력창: ' + (ta ? desc(ta) : '없음'));
        const modelImgs = Array.from(document.querySelectorAll('img[alt]'))
            .filter(i => /^(gemini|claude|gpt|deepseek|glm|breeze|momo|donald|huey)/i.test(i.getAttribute('alt') || ''));
        add('모델 아이콘 수: ' + modelImgs.length);
        if (modelImgs.length) {
            add('alt 목록: ' + modelImgs.slice(0, 12).map(i => i.getAttribute('alt')).join(', '));
            const btn = modelImgs[0].closest('button, [role="button"]');
            add('첫 아이콘의 버튼 마크업:');
            add(skeleton(btn || modelImgs[0], 900));
        }
        const selected = document.querySelector('button.bg-background-900.shadow-lg');
        add('선택 표시(bg-background-900 shadow-lg) 요소: ' + (selected ? desc(selected) : '없음'));

        /* --- 6. 숨김/차단 모달 --- */
        sec('6. 숨김/차단 관리 창 (열어둔 상태면 잡힙니다)');
        let modal = null;
        document.querySelectorAll('[role="dialog"], [aria-modal="true"], body > div, body > div > div').forEach(el => {
            if (modal || el.closest('#cdz-panel, #cd-dock')) return;
            const t = el.innerText || '';
            if (t.includes('숨김') && t.includes('차단') && /@[A-Za-z0-9._-]{2,}/.test(t)) modal = el;
        });
        if (!modal) add('안 열려 있음');
        else {
            add('찾음: ' + desc(modal));
            add('role=' + (modal.getAttribute('role') || '없음') +
                ' data-state=' + (modal.getAttribute('data-state') || '없음'));
            const handles = (modal.innerText.match(/@[A-Za-z0-9._-]{2,}/g) || []);
            add('보이는 @아이디 수: ' + handles.length);
            add('마크업:');
            add(skeleton(modal, 2200));
        }

        /* --- 7. 제작/편집 입력칸 --- */
        sec('7. 제작·편집 입력칸');
        const fields = Array.from(document.querySelectorAll('textarea, input[type="text"], input:not([type])'))
            .filter(el => !el.closest('#cdz-panel'));
        add('입력칸 수: ' + fields.length);
        fields.slice(0, 14).forEach((el, i) => {
            add('  ' + (i + 1) + ') id=' + (el.id || '없음') +
                ' / placeholder=' + ((el.getAttribute('placeholder') || '').slice(0, 26) || '없음') +
                ' / 입력된 길이=' + (el.value || '').length);
        });
        const widget = Array.from(document.querySelectorAll('[data-slot="select-value"]')).map(e => (e.textContent || '').trim());
        if (widget.length) add('select 표시값: ' + widget.join(' | '));

        /* --- 8. Radix 모달 잔존 확인 --- */
        sec('8. 문서에 남아 있는 모달성 요소 (버튼이 숨던 원인 확인용)');
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="menu"], [aria-modal="true"]'));
        add('총 ' + dialogs.length + '개');
        dialogs.slice(0, 8).forEach((d, i) => {
            const r = d.getBoundingClientRect();
            add('  ' + (i + 1) + ') role=' + (d.getAttribute('role') || '-') +
                ' state=' + (d.getAttribute('data-state') || '-') +
                ' 크기=' + Math.round(r.width) + 'x' + Math.round(r.height) +
                ' 표시=' + getComputedStyle(d).display);
        });

        add('');
        add('===== 끝 =====');
        return L.join('\n');
    }

    function desc(el) {
        if (!el || !el.tagName) return '(요소 아님)';
        const cls = (el.className && typeof el.className === 'string')
            ? '.' + el.className.trim().split(/\s+/).slice(0, 6).join('.') : '';
        return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls.slice(0, 160);
    }

    function chain(el, depth) {
        const parts = [];
        let cur = el;
        for (let i = 0; i < depth && cur; i++) {
            parts.push(desc(cur));
            cur = cur.parentElement;
        }
        return parts.join('  <  ');
    }

    console.log('[케덕 0번 진단] 준비됨 · 우측 🩺 버튼');
})();
