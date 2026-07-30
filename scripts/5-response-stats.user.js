// ==UserScript==
// @name         케덕 5. 모델별 응답 글자수 통계
// @namespace    caveduck-manager
// @version      1.0
// @description  어떤 모델로 받은 응답인지, 글자수가 몇 자인지, 그 모델 평균·전체 평균보다 몇 % 늘었/줄었는지를 응답이 끝나는 즉시 보여줍니다. 수정 화면에 들어가지 않아도 됩니다.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const LOG_KEY = 'cds_log';   // [{ts, model, chars, room}]
    const CFG_KEY = 'cds_cfg';

    let log = GM_getValue(LOG_KEY, []);
    let cfg = { hud: true, ...GM_getValue(CFG_KEY, {}) };

    const MAX_LOG = 600;

    function isChatRoom() { return /\/talk\//.test(location.pathname); }
    function roomId() {
        const m = location.pathname.match(/\/talk\/([A-Za-z0-9-]{6,})/);
        return m ? m[1] : '';
    }

    /* ===================== 공용 런처 독 ===================== */
    function getDock() {
        let dock = document.getElementById('cd-dock');
        if (dock) return dock;
        dock = document.createElement('div');
        dock.id = 'cd-dock';
        let top = 30;
        try { const s = JSON.parse(localStorage.getItem('cd_dock_pos') || 'null'); if (s) top = s.top; } catch (e) {}
        dock.style.cssText = `position:fixed; right:0; top:${top}%; z-index:2147483000;
            display:flex; flex-direction:column; gap:4px; align-items:flex-end; padding:4px 0;`;
        document.body.appendChild(dock);
        return dock;
    }
    function addLauncher(label, title, color, onClick) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = label; b.title = title;
        b.style.cssText = `width:34px; height:34px; border:none; border-radius:10px 0 0 10px; cursor:pointer;
            background:${color}; color:#111; font-size:15px; line-height:1; box-shadow:-2px 2px 8px rgba(0,0,0,.5);`;
        b.addEventListener('click', e => { e.stopPropagation(); onClick(); });
        getDock().appendChild(b);
        return b;
    }

    GM_addStyle(`
        #cds-panel {
            display:none; position:fixed; top:0; right:0; bottom:0; width:400px; max-width:96vw;
            background:#0f1116; color:#e6e9ef; z-index:2147481300; box-sizing:border-box; padding:18px;
            border-left:1px solid #232833; box-shadow:-10px 0 34px rgba(0,0,0,.65); overflow-y:auto; font-size:13px;
        }
        #cds-panel h3 { margin:0 0 14px; font-size:15px; color:#fff; border-left:4px solid #ff9f43; padding-left:10px; }
        .cds-card { background:#151922; border:1px solid #242b38; border-radius:9px; padding:14px; margin-bottom:11px; }
        .cds-model { font-size:12px; color:#ff9f43; font-weight:bold; letter-spacing:.2px; }
        .cds-score { font-size:36px; font-weight:800; font-family:monospace; line-height:1; margin-top:6px; }
        .cds-score small { font-size:12px; color:#7d8798; font-weight:normal; font-family:inherit; }
        .cds-up { color:#4ade80; } .cds-flat { color:#ffd93d; } .cds-down { color:#ff6b6b; }
        .cds-line { font-size:12px; color:#9aa5b6; margin-top:8px; line-height:1.75; }
        .cds-line b { color:#fff; font-family:monospace; }

        .cds-chart { position:relative; display:flex; align-items:flex-end; gap:2px; height:110px;
            background:#0b0d12; border:1px solid #1e242f; border-radius:8px; padding:8px; margin-top:12px; overflow:hidden; }
        .cds-bar { flex:1 1 auto; min-width:2px; border-radius:2px 2px 0 0; background:#4ade80; }
        .cds-bar.mid { background:#ffd93d; } .cds-bar.low { background:#ff6b6b; }
        .cds-avgline { position:absolute; left:8px; right:8px; border-top:1px dashed #ff9f43; }
        .cds-axis { display:flex; justify-content:space-between; font-size:10px; color:#5d6675; margin-top:4px; }

        .cds-tbl { width:100%; border-collapse:collapse; font-size:11.5px; margin-top:10px; }
        .cds-tbl th { text-align:left; color:#7d8798; font-weight:normal; padding:5px 3px; border-bottom:1px solid #232833; }
        .cds-tbl td { padding:6px 3px; border-bottom:1px solid #1a1f28; color:#c8d0dc; }
        .cds-tbl td.n { text-align:right; font-family:monospace; }
        .cds-btn { width:100%; padding:9px; margin-top:8px; border:none; border-radius:7px;
            font-weight:bold; font-size:12.5px; cursor:pointer; background:#242b38; color:#cfd6e2; }
        .cds-row { display:flex; align-items:center; gap:9px; margin-top:9px; }
        .cds-row input { width:16px; height:16px; accent-color:#ff9f43; }
        .cds-row label { font-size:12px; color:#c8d0dc; cursor:pointer; }
        .cds-note { font-size:11px; color:#6b7382; line-height:1.6; margin-top:10px; }

        /* 채팅 화면에 상주하는 작은 HUD - 응답이 끝나면 바로 글자수가 뜬다 */
        #cds-hud {
            position:fixed; right:14px; bottom:92px; z-index:2147482900;
            background:rgba(15,17,22,.94); border:1px solid #2b3340; border-radius:10px;
            padding:8px 12px; font-size:11.5px; color:#c8d0dc; line-height:1.6;
            box-shadow:0 4px 16px rgba(0,0,0,.5); cursor:pointer; max-width:230px;
        }
        #cds-hud b { font-family:monospace; color:#fff; }
        #cds-hud .m { color:#ff9f43; font-weight:bold; }
    `);

    /* ===================== 모델 이름 감지 =====================
       채팅 입력창 근처의 모델 선택 버튼 텍스트를 읽는다. (예: "DeepSeek V4 Pro") */
    const MODEL_RE = /(claude|gpt|gemini|deepseek|opus|sonnet|haiku|grok|llama|qwen|mistral|command|nova|kimi|glm|ernie|o[134]\b)/i;

    function detectModel() {
        const input = findInput();
        const scope = input ? (input.closest('form') || input.parentElement?.parentElement?.parentElement) : null;
        const pool = scope ? scope.querySelectorAll('button, [role="button"], span') : document.querySelectorAll('button, [role="button"]');

        for (const el of pool) {
            const t = (el.innerText || '').trim();
            if (!t || t.length > 30) continue;
            if (MODEL_RE.test(t)) return t.replace(/\s+/g, ' ');
        }
        // 입력창 주변에서 못 찾으면 화면 전체에서 한 번 더
        for (const el of document.querySelectorAll('button, [role="button"]')) {
            const t = (el.innerText || '').trim();
            if (t && t.length <= 30 && MODEL_RE.test(t)) return t.replace(/\s+/g, ' ');
        }
        return '알 수 없음';
    }

    function findInput() {
        return document.querySelector('textarea[name="userInput"]')
            || document.querySelector('form textarea')
            || document.querySelector('textarea');
    }

    /* ===================== 응답 감지 (DOM만 사용) =====================
       네트워크를 건드리지 않는다. 대신:
        - 사용자가 보낸 문장을 기억해두고
        - 화면 마지막 메시지의 글자수가 늘어나다가 멈추면 그것을 AI 응답 완료로 본다.
       (사용자 메시지는 처음부터 완성된 길이로 나타나므로 "늘어남"으로 구분된다) */
    let lastUserText = '';
    let watch = { el: null, len: 0, still: 0, grew: false };
    let globalClickBound = false;

    function captureUserSend() {
        const input = findInput();
        if (!input) return;

        // 전송 버튼 클릭 감지는 document 하나에만 건다 (입력창이 다시 만들어져도 중복 등록 방지)
        if (!globalClickBound) {
            globalClickBound = true;
            document.addEventListener('click', (e) => {
                const b = e.target.closest?.('button');
                if (!b) return;
                const cur = findInput();
                if (cur && cur.value.trim()) lastUserText = cur.value.trim();
            }, true);
        }

        if (input.dataset.cdsBound === '1') return;
        input.dataset.cdsBound = '1';
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) lastUserText = input.value.trim();
        });
        const form = input.closest('form');
        if (form) form.addEventListener('submit', () => { lastUserText = input.value.trim(); });
    }

    // 메시지 목록 컨테이너를 추정한다: 텍스트가 긴 자식이 여러 개 붙어 있는 요소.
    // 이 탐색은 DOM 전체를 훑으므로 매 tick마다 하면 무겁다 → 찾은 요소를 캐시하고
    // 화면에서 떨어져 나갔거나 20초가 지났을 때만 다시 찾는다.
    let listCache = { el: null, ts: 0 };

    function findMessageList() {
        const now = Date.now();
        if (listCache.el && document.body.contains(listCache.el) && now - listCache.ts < 20000) {
            return listCache.el;
        }

        let best = null, bestScore = 0;
        document.querySelectorAll('main div, section div, [class*="chat"] div, [class*="message"] div').forEach(el => {
            if (el.closest('#cds-panel, #cd-dock, #cdc-panel, #cdn-panel, #cdp-panel, #cda-panel')) return;
            let n = 0;
            for (const c of el.children) {
                if ((c.textContent || '').trim().length > 40) n++;
            }
            if (n >= 2 && n > bestScore) { bestScore = n; best = el; }
        });

        // 위 선택자로 못 찾으면 한 번만 전체를 훑는다
        if (!best) {
            document.querySelectorAll('div, main, section, ul').forEach(el => {
                if (el.closest('#cds-panel, #cd-dock, #cdc-panel, #cdn-panel, #cdp-panel, #cda-panel')) return;
                let n = 0;
                for (const c of el.children) {
                    if ((c.textContent || '').trim().length > 40) n++;
                }
                if (n >= 2 && n > bestScore) { bestScore = n; best = el; }
            });
        }

        listCache = { el: best, ts: now };
        return best;
    }

    function tick() {
        if (!isChatRoom()) return;
        captureUserSend();

        const list = findMessageList();
        if (!list || !list.lastElementChild) return;

        const el = list.lastElementChild;
        const text = (el.innerText || '').trim();
        const len = text.length;

        if (watch.el !== el) {
            watch = { el, len, still: 0, grew: false };
            return;
        }

        if (len > watch.len) {
            watch.len = len;
            watch.still = 0;
            watch.grew = true;      // 스트리밍으로 자라는 중 → AI 응답
            return;
        }

        if (!watch.grew) return;    // 처음부터 완성돼 있던 블록(=사용자 메시지)은 무시
        watch.still++;
        if (watch.still < 2) return;

        // 안정화됨 → 기록
        watch.grew = false;
        if (len < 20) return;
        if (lastUserText && text.startsWith(lastUserText.slice(0, 30))) return;

        record(detectModel(), len);
    }

    function record(model, chars) {
        const last = log[log.length - 1];
        // 같은 응답을 두 번 세지 않도록 직전 기록과 동일하면 건너뜀
        if (last && last.chars === chars && Date.now() - last.ts < 8000) return;

        log.push({ ts: Date.now(), model, chars, room: roomId() });
        if (log.length > MAX_LOG) log = log.slice(-MAX_LOG);
        GM_setValue(LOG_KEY, log);
        renderHud();
        if (panel && panel.style.display === 'block') renderPanel();
    }

    /* ===================== 집계 ===================== */
    const avg = (arr) => arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;

    function summary() {
        const all = log.map(x => x.chars);
        const overall = avg(all);
        const byModel = {};
        log.forEach(x => {
            const k = x.model || '알 수 없음';
            (byModel[k] = byModel[k] || []).push(x.chars);
        });
        return { overall, byModel, total: log.length };
    }

    function pct(value, base) {
        if (!base) return null;
        return Math.round(((value - base) / base) * 100);
    }

    function pctText(p) {
        if (p === null) return '-';
        if (p > 0) return `▲ ${p}% 늘었음`;
        if (p < 0) return `▼ ${Math.abs(p)}% 줄었음`;
        return '= 평균과 같음';
    }

    function pctClass(p) {
        if (p === null) return 'cds-flat';
        if (p >= 5) return 'cds-up';
        if (p <= -5) return 'cds-down';
        return 'cds-flat';
    }

    /* ===================== HUD ===================== */
    let hud;
    function renderHud() {
        if (!cfg.hud || !isChatRoom()) { if (hud) hud.style.display = 'none'; return; }
        if (!hud) {
            hud = document.createElement('div');
            hud.id = 'cds-hud';
            hud.title = '클릭하면 상세 통계';
            hud.addEventListener('click', (e) => {
                e.stopPropagation();
                panel.style.display = 'block';
                renderPanel();
            });
            document.body.appendChild(hud);
        }
        hud.style.display = 'block';

        const last = log[log.length - 1];
        if (!last) {
            hud.innerHTML = `<span class="m">${esc(detectModel())}</span><br>응답을 기다리는 중`;
            return;
        }
        const s = summary();
        const mAvg = avg(s.byModel[last.model] || []);
        const pModel = pct(last.chars, mAvg);
        const pAll = pct(last.chars, s.overall);
        hud.innerHTML = `<span class="m">${esc(last.model)}</span><br>
            마지막 응답 <b>${last.chars.toLocaleString()}</b>자<br>
            이 모델 평균 <b>${mAvg.toLocaleString()}</b> · <span class="${pctClass(pModel)}">${pctText(pModel)}</span><br>
            전체 평균 <b>${s.overall.toLocaleString()}</b> · <span class="${pctClass(pAll)}">${pctText(pAll)}</span>`;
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

    function renderPanel() {
        const s = summary();
        const cur = detectModel();
        const last = log[log.length - 1];
        const recent = log.slice(-30);
        const mList = s.byModel[cur] || [];
        const mAvg = avg(mList);
        const recent5 = avg(log.slice(-5).map(x => x.chars));

        // "지금 몇 점" - 최근 5응답 평균이 이 모델의 평소 평균 대비 몇 %인지 (100 = 평소와 동일)
        const score = mAvg ? Math.max(0, Math.min(200, Math.round((recent5 / mAvg) * 100))) : 0;
        const scoreCls = score >= 105 ? 'cds-up' : (score >= 90 ? 'cds-flat' : 'cds-down');
        const verdict = !mAvg ? '데이터가 더 필요합니다'
            : score >= 115 ? '평소보다 길게 씁니다'
            : score >= 90 ? '평소와 비슷합니다'
            : score >= 70 ? '평소보다 짧아졌습니다'
            : '눈에 띄게 짧아졌습니다';

        const chartMax = Math.max(1, ...recent.map(x => x.chars));
        const avgY = s.overall && chartMax ? (1 - s.overall / chartMax) * 94 : 0;

        panel.innerHTML = `
            <h3>응답 글자수 통계</h3>

            <div class="cds-card">
                <div class="cds-model">현재 모델 · ${esc(cur)}</div>
                <div class="cds-score ${scoreCls}">${mAvg ? score : '--'}<small> / 100 (평소=100)</small></div>
                <div class="cds-line">${verdict}</div>
                <div class="cds-line">
                    마지막 응답 <b>${last ? last.chars.toLocaleString() : '-'}</b>자
                    ${last ? `<span class="${pctClass(pct(last.chars, mAvg))}">(${pctText(pct(last.chars, mAvg))})</span>` : ''}<br>
                    이 모델 평균 <b>${mAvg.toLocaleString()}</b>자 · ${mList.length}회<br>
                    전체 평균 <b>${s.overall.toLocaleString()}</b>자 · ${s.total}회<br>
                    이 모델은 전체 평균보다 <span class="${pctClass(pct(mAvg, s.overall))}">${pctText(pct(mAvg, s.overall))}</span>
                </div>
            </div>

            <div class="cds-card">
                <div class="cds-model">최근 ${recent.length}개 응답 길이</div>
                <div class="cds-chart">
                    ${s.overall ? `<div class="cds-avgline" style="top:${8 + avgY}px;"></div>` : ''}
                    ${recent.map(x => {
                        const h = Math.max(3, Math.round((x.chars / chartMax) * 100));
                        const r = s.overall ? x.chars / s.overall : 1;
                        const cls = r >= 1 ? '' : (r >= 0.8 ? ' mid' : ' low');
                        return `<div class="cds-bar${cls}" style="height:${h}%"
                            title="${new Date(x.ts).toLocaleString()}\n${esc(x.model)}\n${x.chars}자"></div>`;
                    }).join('')}
                </div>
                <div class="cds-axis"><span>오래된 응답</span><span>주황 점선 = 전체 평균</span><span>최근</span></div>
            </div>

            <div class="cds-card">
                <div class="cds-model">모델별 비교</div>
                <table class="cds-tbl">
                    <tr><th>모델</th><th class="n">응답</th><th class="n">평균 글자</th><th class="n">전체 대비</th></tr>
                    ${Object.keys(s.byModel).sort((a, b) => s.byModel[b].length - s.byModel[a].length).map(k => {
                        const a = avg(s.byModel[k]);
                        const p = pct(a, s.overall);
                        return `<tr>
                            <td>${esc(k)}</td>
                            <td class="n">${s.byModel[k].length}</td>
                            <td class="n">${a.toLocaleString()}</td>
                            <td class="n ${pctClass(p)}">${p === null ? '-' : (p > 0 ? '+' : '') + p + '%'}</td>
                        </tr>`;
                    }).join('')}
                </table>
            </div>

            <div class="cds-row">
                <input type="checkbox" id="cds-hudchk" ${cfg.hud ? 'checked' : ''}>
                <label for="cds-hudchk">채팅 화면에 작은 글자수 표시 띄우기</label>
            </div>
            <button type="button" class="cds-btn" id="cds-export">기록 복사 (CSV)</button>
            <button type="button" class="cds-btn" id="cds-reset">기록 초기화</button>
            <button type="button" class="cds-btn" id="cds-close">닫기</button>

            <div class="cds-note">
                모델 이름은 입력창 옆의 선택 버튼 글자를 읽어옵니다. 응답 도중에 모델을 바꾸면 바뀐 이름으로 기록됩니다.
                네트워크나 API는 건드리지 않고 화면에 그려진 내용만 셉니다.
            </div>
        `;

        panel.querySelector('#cds-close').addEventListener('click', () => { panel.style.display = 'none'; });
        panel.querySelector('#cds-hudchk').addEventListener('change', e => {
            cfg.hud = e.target.checked; GM_setValue(CFG_KEY, cfg); renderHud();
        });
        panel.querySelector('#cds-reset').addEventListener('click', () => {
            log = []; GM_setValue(LOG_KEY, log); renderPanel(); renderHud();
        });
        panel.querySelector('#cds-export').addEventListener('click', () => {
            const csv = '시각,모델,글자수,채팅방\n' + log.map(x =>
                `${new Date(x.ts).toISOString()},"${x.model}",${x.chars},${x.room}`).join('\n');
            const ta = document.createElement('textarea');
            ta.value = csv; ta.style.cssText = 'position:fixed;opacity:0;';
            document.body.appendChild(ta); ta.select();
            try { document.execCommand('copy'); } catch (e) {}
            ta.remove();
            alert('CSV를 클립보드에 복사했습니다.');
        });
    }

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function start() {
        build();
        addLauncher('📊', '응답 글자수 통계', '#ff9f43', () => {
            const on = panel.style.display === 'block';
            panel.style.display = on ? 'none' : 'block';
            if (!on) renderPanel();
        });

        renderHud();
        // 1초 폴링. MutationObserver로 스트리밍 텍스트를 좇으면 초당 수십 번 콜백이 돌아 무거워진다.
        setInterval(tick, 900);
        setInterval(() => { if (cfg.hud) renderHud(); }, 3000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
