// ==UserScript==
// @name         케덕 3. 채팅방 메모 (붙여넣기 보관함)
// @namespace    caveduck-manager
// @version      1.0
// @description  자주 쓰는 OOC·지시문을 저장해두고 채팅 입력창에 한 번에 꽂아넣습니다. 검색·수정·복사 지원.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const KEY = 'cdn_memos';

    const presets = [
        {
            id: 'p1',
            title: '대사 반복 금지',
            content: 'OOC: PC의 대사나 행동을 앵무새처럼 다시 언급하지 마세요. PC의 모든 행위는 PC를 연기하는 사용자가 직접 서술합니다. NPC가 PC의 행동과 감정을 멋대로 왜곡하거나 과대해석하지 않습니다.',
            date: ''
        },
        {
            id: 'p2',
            title: '전개 속도 늦추기',
            content: 'OOC: 대화를 급하게 끝내려 하지 말고, 주변 환경 묘사와 대화 사이의 여백을 충분히 살려 천천히 묘사하세요.',
            date: ''
        }
    ];

    let memos = GM_getValue(KEY, presets);
    let query = '';
    let editing = null;

    function isChatRoom() { return /\/talk\//.test(location.pathname); }

    /* ===================== 공용 런처 독 ===================== */
    const CD_SLOT = 3;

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
        #cdn-panel {
            display:none; position:fixed; top:0; right:40px; bottom:0; width:360px; max-width:94vw;
            background:#121216; color:#e8e8e8; z-index:2147481500; box-sizing:border-box;
            border-left:1px solid #2a2a33; box-shadow:-10px 0 34px rgba(0,0,0,.65);
            flex-direction:column; font-size:13px;
        }
        #cdn-panel.on { display:flex; }
        .cdn-head { display:flex; align-items:center; gap:8px; padding:14px 14px 10px; flex-shrink:0; }
        .cdn-head b { flex:1; font-size:15px; color:#fff; }
        .cdn-x { border:none; background:#242430; color:#bbb; border-radius:6px; cursor:pointer; padding:5px 9px; font-size:12px; }
        .cdn-x:hover { color:#fff; }
        .cdn-tools { padding:0 14px 10px; flex-shrink:0; }
        .cdn-tools input { width:100%; box-sizing:border-box; padding:8px 11px; background:#1d1d24;
            border:1px solid #3a3a46; border-radius:7px; color:#fff; font-size:12.5px; outline:none; }
        .cdn-tools input:focus { border-color:#8b5cf6; }
        .cdn-add { width:100%; margin-top:8px; padding:9px; border:1px dashed #4b3f7a; border-radius:7px;
            background:#241f38; color:#b79dff; font-weight:bold; font-size:12.5px; cursor:pointer; }
        .cdn-add:hover { background:#2e2748; }
        #cdn-editor { display:none; padding:0 14px 12px; flex-shrink:0; }
        #cdn-editor input, #cdn-editor textarea {
            width:100%; box-sizing:border-box; margin-top:7px; padding:9px; background:#1d1d24;
            border:1px solid #3a3a46; border-radius:7px; color:#fff; font-size:12.5px; outline:none;
        }
        #cdn-editor textarea { height:110px; resize:vertical; line-height:1.6; }
        .cdn-row2 { display:flex; gap:7px; margin-top:8px; }
        .cdn-row2 button { flex:1; padding:8px; border:none; border-radius:7px; font-size:12px; font-weight:bold; cursor:pointer; }
        .cdn-save { background:#8b5cf6; color:#fff; }
        .cdn-cancel { background:#282832; color:#ccc; }
        #cdn-list { flex:1; overflow-y:auto; padding:0 14px 16px; }
        .cdn-card { background:#191920; border:1px solid #2b2b36; border-radius:9px; padding:12px; margin-bottom:10px; }
        .cdn-title { font-size:13px; font-weight:bold; color:#fff; }
        .cdn-date { font-size:10.5px; color:#666; margin-top:2px; }
        .cdn-text { font-size:11.5px; color:#a8a8b2; line-height:1.55; margin-top:8px;
            white-space:pre-wrap; word-break:break-word; max-height:76px; overflow:hidden; }
        .cdn-acts { display:flex; gap:6px; margin-top:9px; }
        .cdn-acts button { flex:1; padding:7px 4px; border:1px solid #34343f; border-radius:6px;
            background:#22222b; color:#ddd; font-size:11px; font-weight:bold; cursor:pointer; }
        .cdn-acts button:hover { background:#2e2e39; color:#fff; }
        .cdn-acts .del { flex:0 0 34px; color:#ff7b7b; }
    `);

    let panel;

    function build() {
        panel = document.createElement('div');
        panel.id = 'cdn-panel';
        panel.innerHTML = `
            <div class="cdn-head">
                <b>메모 보관함</b>
                <button class="cdn-x" id="cdn-close">✕</button>
            </div>
            <div class="cdn-tools">
                <input type="text" id="cdn-q" placeholder="🔍 제목·내용 검색">
                <button class="cdn-add" id="cdn-new">+ 새 메모</button>
            </div>
            <div id="cdn-editor">
                <input type="text" id="cdn-t" placeholder="제목">
                <textarea id="cdn-c" placeholder="내용 (예: OOC: ...)"></textarea>
                <div class="cdn-row2">
                    <button class="cdn-cancel" id="cdn-cancel">취소</button>
                    <button class="cdn-save" id="cdn-ok">저장</button>
                </div>
            </div>
            <div id="cdn-list"></div>
        `;
        document.body.appendChild(panel);
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            panel.addEventListener(t, e => e.stopPropagation()));

        const q = s => panel.querySelector(s);
        q('#cdn-close').addEventListener('click', () => { panel.classList.remove('on'); cdDockOffset(0); });
        q('#cdn-q').addEventListener('input', e => { query = e.target.value; render(); });
        q('#cdn-new').addEventListener('click', () => openEditor(null));
        q('#cdn-cancel').addEventListener('click', () => closeEditor());
        q('#cdn-ok').addEventListener('click', () => saveEditor());
        render();
    }

    function openEditor(memo) {
        editing = memo ? memo.id : null;
        panel.querySelector('#cdn-t').value = memo ? memo.title : '';
        panel.querySelector('#cdn-c').value = memo ? memo.content : '';
        panel.querySelector('#cdn-ok').textContent = memo ? '수정 저장' : '저장';
        panel.querySelector('#cdn-editor').style.display = 'block';
        panel.querySelector('#cdn-t').focus();
    }
    function closeEditor() {
        editing = null;
        panel.querySelector('#cdn-editor').style.display = 'none';
    }
    function saveEditor() {
        const t = panel.querySelector('#cdn-t').value.trim();
        const c = panel.querySelector('#cdn-c').value.trim();
        if (!t || !c) { toast('제목과 내용을 채워주세요'); return; }
        const now = new Date();
        const d = `${now.getFullYear()}.${now.getMonth() + 1}.${now.getDate()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        if (editing) {
            const m = memos.find(x => x.id === editing);
            if (m) { m.title = t; m.content = c; m.date = d + ' (수정)'; }
        } else {
            memos.unshift({ id: 'm' + Date.now(), title: t, content: c, date: d });
        }
        GM_setValue(KEY, memos);
        closeEditor();
        render();
    }

    function render() {
        const list = panel.querySelector('#cdn-list');
        const k = query.trim().toLowerCase();
        const view = k ? memos.filter(m => (m.title + m.content).toLowerCase().includes(k)) : memos;

        if (!view.length) {
            list.innerHTML = `<div style="text-align:center;color:#666;padding:26px;font-size:12px;">
                ${memos.length ? '검색 결과가 없습니다.' : '메모가 없습니다. 위에서 추가하세요.'}</div>`;
            return;
        }

        list.innerHTML = '';
        view.forEach(m => {
            const card = document.createElement('div');
            card.className = 'cdn-card';
            card.innerHTML = `
                <div class="cdn-title"></div>
                <div class="cdn-date"></div>
                <div class="cdn-text"></div>
                <div class="cdn-acts">
                    <button data-a="inject">입력창에 넣기</button>
                    <button data-a="edit">수정</button>
                    <button data-a="copy">복사</button>
                    <button data-a="del" class="del">🗑</button>
                </div>`;
            card.querySelector('.cdn-title').textContent = m.title;
            card.querySelector('.cdn-date').textContent = m.date || '';
            card.querySelector('.cdn-text').textContent = m.content;
            card.querySelector('[data-a=inject]').addEventListener('click', () => inject(m.content));
            card.querySelector('[data-a=edit]').addEventListener('click', () => openEditor(m));
            card.querySelector('[data-a=copy]').addEventListener('click', () => copy(m.content));
            card.querySelector('[data-a=del]').addEventListener('click', () => {
                memos = memos.filter(x => x.id !== m.id);
                GM_setValue(KEY, memos);
                render();
            });
            list.appendChild(card);
        });
    }

    // React가 관리하는 입력창은 value를 그냥 대입하면 내부 상태가 안 바뀌어 되돌아간다.
    // 네이티브 setter를 직접 호출한 뒤 input 이벤트를 발생시켜야 React가 인식한다.
    function findChatInput() {
        return document.querySelector('textarea[name="userInput"]')
            || document.querySelector('form textarea')
            || document.querySelector('textarea');
    }

    function inject(text) {
        const el = findChatInput();
        if (!el) { copy(text, '입력창을 못 찾아 클립보드에 복사했습니다'); return; }
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        const merged = el.value ? el.value.replace(/\s*$/, '') + '\n\n' + text : text;
        el.focus();
        setter.call(el, merged);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        try { el.setSelectionRange(merged.length, merged.length); } catch (e) {}
        toast('입력창에 넣었습니다');
    }

    function copy(text, msg) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); toast(msg || '복사했습니다'); } catch (e) { toast('복사 실패'); }
        ta.remove();
    }

    function toast(msg) {
        const old = document.getElementById('cdn-toast');
        if (old) old.remove();
        const t = document.createElement('div');
        t.id = 'cdn-toast';
        t.textContent = msg;
        t.style.cssText = `position:fixed; left:50%; transform:translateX(-50%); bottom:28px;
            background:#8b5cf6; color:#fff; padding:9px 18px; border-radius:999px; font-size:12.5px;
            font-weight:bold; z-index:2147483200; box-shadow:0 4px 14px rgba(0,0,0,.5); pointer-events:none;`;
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 1900);
    }

    function start() {
        if (!isChatRoom()) return;
        build();
        cdAddLauncher(CD_SLOT, '📝', '메모 보관함', '#b79dff', () => {
            const on = panel.classList.toggle('on');
            cdDockOffset(on ? panel.offsetWidth : 0);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
