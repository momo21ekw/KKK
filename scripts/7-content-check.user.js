// ==UserScript==
// @name         케덕 7. 제작 지침 점검
// @namespace    caveduck-manager
// @version      1.0
// @description  캐릭터 편집 화면의 입력칸을 전부 읽어 지침 품질을 점검합니다. 필수 항목 진행도, 글자수 한도, 지시문 모순, 플레이스홀더 표기 혼용, 문체, 오타, 위젯/상태변수 불일치를 항목별 카드로 보여줍니다.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const CFG_KEY = 'cdg_cfg';
    let cfg = { lastManual: '', ...GM_getValue(CFG_KEY, {}) };

    /* ===================== 공용 런처 독 ===================== */
    const CD_SLOT = 7;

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

    /* ===================== 필드 인식 =====================
       케덕 편집 화면은 입력칸마다 id를 준다.
         details.first_mes.0.title / .secrets / .writing_guide / .persona_guide
       그리고 각 칸 옆에 "1 / 10,000" 형태로 한도를 직접 표시한다.
       한도를 코드에 박아넣지 않고 화면에서 읽어오면, 케덕이 한도를 바꿔도 따라간다. */
    // 실제 편집 화면에서 확인된 id (진단 리포트 기준):
    //   char-persona                        등장인물 설명
    //   dedicated-world-scenario-content    세계관
    //   user-desc                           사용자에게 표시될 소개글 (HTML 들어가는 칸)
    //   details.first_mes.N.title/.secrets/.writing_guide/.persona_guide   에피소드 계열
    // isHtml=true 인 칸은 HTML 덩어리라서 텍스트 규칙을 적용하면 오탐만 쏟아진다.
    // 그런 칸은 개수만 세고 6번 HTML 점검으로 넘긴다.
    const ID_LABELS = [
        [/^char-persona$/i, '등장인물 설명', true, false],
        [/^dedicated-world-scenario-content$/i, '세계관', true, false],
        [/^user-desc$/i, '소개글 (사용자에게 표시)', false, true],
        [/\.title$/i, '에피소드 제목', true, false],
        [/\.secrets$/i, '비밀', false, false],
        [/\.writing_guide$/i, '문체 가이드', false, false],
        [/\.persona_guide$/i, '페르소나 가이드', false, false],
        [/first_mes\.\d+$/i, '에피소드 내용', true, false],
        [/^char-name$|^name$|char_?name/i, '캐릭터 이름', true, false],
        [/lore/i, '로어북', false, false],
        [/example|sample/i, '예시 대화', false, false],
        [/greeting|intro/i, '첫 인사', false, false],
        [/(world|scenario|setting)/i, '세계관', true, false],
        [/(description|persona|profile)/i, '등장인물 설명', true, false]
    ];

    const PLACEHOLDER_LABELS = [
        [/등장인물/, '등장인물 설명', true, false],
        [/에피소드 내용/, '에피소드 내용', true, false],
        [/세계관/, '세계관', true, false],
        [/소개글/, '소개글 (사용자에게 표시)', false, true],
        [/비밀/, '비밀', false, false],
        [/문체/, '문체 가이드', false, false],
        [/페르소나/, '페르소나 가이드', false, false],
        [/시뮬레이터 제목|캐릭터 이름|이름을 입력/, '작품 제목', true, false],
        [/제목/, '제목', true, false],
        [/로어/, '로어북', false, false],
        [/예시/, '예시 대화', false, false],
        [/설명/, '설명', true, false]
    ];

    function labelFor(el) {
        const id = el.id || '';
        for (const [re, name, required, isHtml] of ID_LABELS) {
            if (id && re.test(id)) return { name, required, isHtml: !!isHtml };
        }
        const ph = el.getAttribute('placeholder') || '';
        for (const [re, name, required, isHtml] of PLACEHOLDER_LABELS) {
            if (ph && re.test(ph)) return { name, required, isHtml: !!isHtml };
        }
        if (id) {
            const lb = document.querySelector('label[for="' + CSS.escape(id) + '"]');
            if (lb && lb.textContent.trim()) {
                return { name: lb.textContent.trim().slice(0, 20), required: false, isHtml: false };
            }
        }
        return { name: (ph || '입력칸').slice(0, 20), required: false, isHtml: false };
    }

    // HTML 인지 실제 내용으로도 한 번 더 본다 (id/placeholder 가 바뀌어도 걸리게)
    function looksHtml(v) {
        return /<\w+[^>]*>/.test(v) && (v.match(/<\w+/g) || []).length >= 3;
    }

    // 화면에 표시된 "N / M" 카운터에서 한도를 읽는다
    function limitFor(el) {
        let node = el;
        for (let i = 0; i < 5 && node; i++) {
            node = node.parentElement;
            if (!node) break;
            for (const s of node.querySelectorAll('span, div')) {
                const t = (s.textContent || '').trim();
                const m = t.match(/^(\d[\d,]*)\s*\/\s*(\d[\d,]*)$/);
                if (m) return parseInt(m[2].replace(/,/g, ''), 10);
            }
        }
        return 0;
    }

    function collectFields() {
        const out = [];
        const seen = new Set();
        document.querySelectorAll('textarea, input[type="text"], input:not([type])').forEach(el => {
            // 다른 스크립트들의 입력칸이 섞여 들어오지 않게 전부 제외
            if (el.closest('#cdg-panel, #cdp-panel, #cdn-panel, #cdm-panel, #cds-panel, #cda-panel, #cdc-panel, #cdz-panel, #cd-dock')) return;
            if (el.type === 'file' || el.type === 'checkbox' || el.type === 'hidden') return;

            const value = el.value || '';
            const meta = labelFor(el);
            const limit = limitFor(el);

            // id도 placeholder도 없고 한도 표시도 없는 칸은 케덕의 내부 입력일 가능성이 높다 (노이즈)
            if (!el.id && !el.getAttribute('placeholder') && !limit) return;

            const key = meta.name + '|' + (el.id || '') + '|' + value.slice(0, 20);
            if (seen.has(key)) return;
            seen.add(key);

            out.push({
                el, id: el.id || '', name: meta.name, required: meta.required,
                value, limit, isHtml: meta.isHtml || looksHtml(value)
            });
        });
        return out;
    }

    function isEditPage(fields) {
        if (/\/(creates?|edit)/i.test(location.pathname)) return true;
        return fields.some(f => /^details\./.test(f.id));
    }

    /* ===================== 점검 규칙 ===================== */
    const TYPOS = [
        ['되요', '돼요'], ['뵈요', '봬요'], ['몇일', '며칠'], ['어떻해', '어떡해'],
        ['금새', '금세'], ['있읍니다', '있습니다'], ['역활', '역할'], ['왠일', '웬일'],
        ['오랫만', '오랜만'], ['뭐에요', '뭐예요'], ['설레임', '설렘'], ['가르키', '가리키'],
        ['희안', '희한'], ['어의없', '어이없'], ['문안하', '무난하'], ['갈께', '갈게'],
        ['할께', '할게'], ['들이키', '들이켜'], ['개구장이', '개구쟁이'], ['치루', '치르'],
        ['않되', '안 되'], ['좇아', '좋아'], ['이던지', '이든지']
    ];

    const CONTRADICTIONS = [
        [/(짧게|간결|간략|단문)/, /(길게|자세히|풍부하게|장문|충분히 길)/, '길이 지시가 서로 반대입니다'],
        [/(존댓말|경어|~습니다)/, /(반말|편하게 말|~야\b)/, '말투 지시가 서로 반대입니다'],
        [/1인칭/, /3인칭/, '인칭 지시가 서로 반대입니다'],
        [/(감정 표현 금지|감정을 드러내지)/, /(감정을 풍부|감정 표현을 살려)/, '감정 표현 지시가 서로 반대입니다']
    ];

    function checkField(f) {
        const issues = [];
        const add = (level, title, why, snip) => issues.push({ level, title, why, snip });
        const v = f.value;
        const text = v.trim();

        if (!text) {
            if (f.required) add('fatal', '비어 있습니다', '필수 항목입니다. 비워두면 모델이 참고할 근거가 없습니다.');
            else add('tip', '비어 있습니다', '선택 항목이지만 채우면 결과가 안정됩니다.');
            return issues;
        }

        // HTML 덩어리인 칸(소개글 등)에 문체·오타 규칙을 돌리면 태그 때문에 오탐만 나온다.
        // 분량만 확인하고 HTML 점검으로 넘긴다.
        if (f.isHtml) {
            if (f.limit && v.length > f.limit) {
                add('fatal', `한도 초과 ${v.length.toLocaleString()} / ${f.limit.toLocaleString()}`, '저장 시 잘립니다.');
            }
            add('tip', 'HTML이 들어 있는 칸입니다',
                `태그가 섞여 있어 여기서는 문체·오타를 보지 않습니다. 현재 ${v.length.toLocaleString()}자. ` +
                '케덕에서 깨지는 태그·CSS가 있는지는 6번 HTML 점검(🧱)에서 이 내용을 붙여넣어 확인하세요.');
            return issues;
        }

        /* 분량 */
        if (f.limit) {
            const ratio = v.length / f.limit;
            if (ratio > 1) add('fatal', `한도 초과 ${v.length.toLocaleString()} / ${f.limit.toLocaleString()}`, '저장 시 잘립니다.');
            else if (ratio > 0.93) add('warn', `한도에 거의 닿음 (${Math.round(ratio * 100)}%)`, '조금만 더 쓰면 잘립니다. 지금 줄여두는 편이 안전합니다.');
            // 비율로 재면 잘 쓴 짧은 글까지 잔소리하게 된다 (10,000자 칸에 250자는 충분히 정상).
            // 그래서 "설명 역할을 하는 큰 칸인데 내용이 절대적으로 얇을 때"만 알려준다.
            else if (f.limit >= 5000 && f.required && text.length < 150) {
                add('tip', `내용이 얇습니다 (${text.length}자)`,
                    '모델이 참고할 근거가 부족합니다. 외형·말투·관계·상황 중 빠진 축을 채우면 결과가 안정됩니다.');
            }
        }

        /* 플레이스홀더 표기 혼용 */
        const ph2 = (v.match(/\{\{\s*(user|char)\s*\}\}/gi) || []).length;
        const ph1 = (v.match(/(?<!\{)\{\s*(user|char)\s*\}(?!\})/gi) || []).length;
        if (ph2 && ph1) {
            add('warn', '플레이스홀더 표기가 섞여 있습니다', `{{user}} 형태 ${ph2}개와 {user} 형태 ${ph1}개가 같이 있습니다. 한쪽으로 통일하세요.`);
        }
        if (/\{\s*(usre|uesr|chr|cha)\s*\}/i.test(v)) {
            add('fatal', '플레이스홀더 오타', '{user} / {char} 철자가 틀리면 그대로 문자열로 출력됩니다.');
        }

        /* 지시문 품질 */
        const negatives = (v.match(/(하지\s?마|하지\s?않|금지|안\s?됨|안\s?된다|말\s?것|없이|절대)/g) || []).length;
        if (negatives >= 6) {
            add('tip', `부정 지시가 ${negatives}곳`, '"하지 마"보다 "이렇게 해"가 훨씬 잘 먹습니다. 원하는 행동으로 바꿔 적어보세요.');
        }
        CONTRADICTIONS.forEach(([a, b, msg]) => {
            if (a.test(v) && b.test(v)) add('warn', '지시가 서로 충돌합니다', msg);
        });
        if (/\bOOC\b/i.test(v) && !/문체|페르소나/.test(f.name)) {
            add('warn', 'OOC 표기가 들어 있습니다', '이 칸의 내용은 프롬프트로 들어갑니다. 모델이 OOC 말투를 따라 쓸 수 있습니다.');
        }

        /* 대사/지문 구분 */
        const quotes = (v.match(/["“”「』']/g) || []).length;
        if (text.length > 150 && quotes === 0 && /(에피소드|예시|첫 인사)/.test(f.name)) {
            add('tip', '대사 표기가 없습니다', '대사에 따옴표를 쓰면 모델이 지문과 대사를 구분해서 따라갑니다.');
        }

        /* 문체 */
        const sentences = text.split(/(?<=[.!?。…])\s+|\n+/).map(s => s.trim()).filter(s => s.length > 1);
        const tooLong = sentences.filter(s => s.length > 150);
        if (tooLong.length) {
            add('warn', `150자 넘는 문장 ${tooLong.length}개`, '한 문장이 길면 모델이 중간을 흘립니다. 끊어 쓰세요.', tooLong[0].slice(0, 60) + '…');
        }
        if (sentences.length >= 6) {
            // 앞 4글자로 자르면 "그는 웃었다 / 그는 걸었다" 처럼 실제로 반복되는 패턴을
            // 서로 다른 키로 세어버린다. 첫 어절 기준으로 세야 잡힌다.
            const starts = {};
            sentences.forEach(s => {
                const k = s.split(/\s+/)[0];
                if (k && k.length >= 2) starts[k] = (starts[k] || 0) + 1;
            });
            const rep = Object.entries(starts).filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]);
            if (rep.length) {
                add('tip', '같은 말로 시작하는 문장 반복',
                    `"${rep[0][0]}" 로 시작하는 문장이 ${rep[0][1]}번. 모델이 이 패턴을 학습해서 그대로 따라 씁니다.`);
            }
        }
        const italic = (v.match(/\*[^*\n]{2,60}\*/g) || []).length;
        if (italic >= 3) add('tip', `이탤릭 표기 ${italic}곳`, '케덕에서는 이탤릭을 지양하는 편이 읽기 좋습니다.');

        /* 오타 / 표기 */
        TYPOS.forEach(([bad, good]) => {
            if (v.includes(bad)) add('warn', `"${bad}" → "${good}"`, '흔한 표기 오류입니다.', bad);
        });
        if (/(?:^|[^ㄱ-ㅎ가-힣])[ㄱ-ㅎㅏ-ㅣ](?:[^ㄱ-ㅎㅏ-ㅣ]|$)/.test(v)) {
            add('warn', '자모가 홀로 남은 곳', '"ㅇ" 처럼 조립되지 않은 낱자가 섞여 있습니다.');
        }
        if (/[!?]{3,}/.test(v)) add('tip', '문장부호 3개 이상 연속', '!!! ??? 는 톤을 흐트립니다.');
        [['(', ')'], ['[', ']'], ['「', '」'], ['『', '』']].forEach(([o, c]) => {
            const a = (v.split(o).length - 1), b = (v.split(c).length - 1);
            if (a !== b) add('warn', `${o}${c} 짝이 안 맞습니다`, `여는 것 ${a}개 / 닫는 것 ${b}개`);
        });
        const dq = (v.match(/"/g) || []).length;
        if (dq % 2 === 1) add('warn', '따옴표(")가 홀수 개', '대사 따옴표가 하나 빠졌을 수 있습니다.');

        return issues;
    }

    // 필드 사이의 관계를 본다 (한 칸만 봐서는 알 수 없는 것들)
    function crossCheck(fields) {
        const issues = [];
        const add = (level, title, why) => issues.push({ level, title, why });
        const byName = {};
        fields.forEach(f => { if (!byName[f.name] || f.value.length > byName[f.name].value.length) byName[f.name] = f; });

        const guide = byName['문체 가이드'];
        const desc = byName['등장인물 설명'];
        const epi = byName['에피소드 내용'];
        const persona = byName['페르소나 가이드'];

        if (guide && !guide.value.trim()) {
            const styleWordsIn = [desc, epi].filter(f => f && /(말투|문체|어조|톤|서술|지문|1인칭|3인칭|현재형|과거형)/.test(f.value));
            if (styleWordsIn.length) {
                add('warn', '문체 지시가 다른 칸에 섞여 있습니다',
                    `문체 가이드가 비어 있는데 "${styleWordsIn[0].name}" 안에 말투·문체 지시가 들어 있습니다. 문체 가이드로 옮기면 더 안정적으로 적용됩니다.`);
            } else {
                add('tip', '문체 가이드가 비어 있습니다', '비워두면 케덕 기본 문체를 씁니다. 원하는 톤이 있으면 여기에 적으세요.');
            }
        }
        if (persona && !persona.value.trim()) {
            add('tip', '페르소나 가이드가 비어 있습니다', '플레이어 페르소나 자동 생성 품질이 떨어집니다. 300자 안에서 방향만 잡아줘도 좋습니다.');
        }

        // 상태창/스탯을 언급했는데 위젯이 "없음"인 경우.
        // 위젯 선택값은 [data-slot="select-value"] 로 노출된다 (확인된 값 예: "🗡️에고소드", "없음")
        const allText = fields.filter(f => !f.isHtml).map(f => f.value).join('\n');
        if (/(상태창|호감도|스탯|게이지|수치|레벨|LV\.?)/i.test(allText)) {
            const widget = Array.from(document.querySelectorAll('[data-slot="select-value"], [role="combobox"]'))
                .map(e => (e.textContent || '').trim()).join(' ');
            if (/없음/.test(widget)) {
                add('warn', '상태창을 언급했는데 위젯이 "없음"입니다',
                    '내용에는 호감도/스탯 같은 수치가 나오는데 위젯이 설정되지 않았습니다. 위젯 없이 수치를 요구하면 모델이 매번 다르게 만들어냅니다.');
            }
            const hasVar = document.body.innerText.includes('상태 변수') &&
                !/상황에 따라 변하는 캐릭터의 상태에 대해 정할 수 있어요[\s\S]{0,80}변수 추가/.test(document.body.innerText);
            if (!hasVar) {
                add('tip', '상태 변수가 비어 있을 수 있습니다', '수치를 쓸 거라면 상태 변수로 등록해두면 값이 튀지 않습니다.');
            }
        }

        return issues;
    }

    /* ===================== 진행도 ===================== */
    // 실제 편집 화면의 필수 항목 기준
    const CORE = ['작품 제목', '등장인물 설명', '세계관', '에피소드 제목', '에피소드 내용'];

    function progress(fields) {
        const filled = CORE.filter(name => fields.some(f => f.name === name && f.value.trim().length > 0));
        return { done: filled.length, total: CORE.length, missing: CORE.filter(n => !filled.includes(n)) };
    }

    function progressWord(done, total) {
        if (done === 0) return '아직 시작 전입니다';
        if (done < total * 0.5) return '기초를 채우는 중입니다';
        if (done < total) return `${total - done}개만 더 채우면 됩니다`;
        return '핵심은 다 채웠습니다. 다듬어볼까요?';
    }

    /* ===================== 스타일 ===================== */
    GM_addStyle(`
        #cdg-panel {
            display:none; position:fixed; top:0; right:40px; bottom:0; width:480px; max-width:98vw;
            background:#0e1013; color:#e6e8ec; z-index:2147481100; box-sizing:border-box;
            border-left:1px solid #23262c; box-shadow:-10px 0 34px rgba(0,0,0,.7);
            flex-direction:column; font-size:13px;
        }
        #cdg-panel.on { display:flex; }
        .cdg-head { display:flex; align-items:center; gap:8px; padding:15px 16px 11px; flex-shrink:0; }
        .cdg-head b { flex:1; font-size:15px; color:#fff; }
        .cdg-mini { border:1px solid #2f333a; background:#1a1d22; color:#aeb4bd; border-radius:6px;
            font-size:11.5px; padding:5px 9px; cursor:pointer; }
        .cdg-mini:hover { color:#fff; border-color:#5ee0a0; }
        .cdg-body { flex:1; overflow-y:auto; padding:0 16px 22px; }

        /* 진행도 게이지 */
        .cdg-prog { background:#14171c; border:1px solid #23262c; border-radius:11px; padding:15px; margin-bottom:12px; }
        .cdg-bars { display:flex; gap:3px; margin-bottom:10px; }
        .cdg-seg { height:5px; flex:1; border-radius:3px; background:#242830; }
        .cdg-seg.on { background:#1CC356; }
        .cdg-prog-t { font-size:15px; font-weight:bold; color:#fff; }
        .cdg-prog-s { font-size:12px; color:#8a929c; margin-top:5px; line-height:1.6; }
        .cdg-score { float:right; font-size:26px; font-weight:800; font-family:monospace; line-height:1; }
        .cdg-good { color:#5ee0a0; } .cdg-mid { color:#ffd93d; } .cdg-bad { color:#ff7a6b; }

        /* 필드 카드 */
        .cdg-card { background:#14171c; border:1px solid #23262c; border-radius:10px;
            padding:12px 13px; margin-bottom:9px; }
        .cdg-card-top { display:flex; align-items:baseline; gap:8px; }
        .cdg-name { font-size:13px; font-weight:bold; color:#fff; flex:1; }
        .cdg-count { font-size:11px; color:#8a929c; font-family:monospace; }
        .cdg-req { font-size:9.5px; background:#2b1f22; color:#ff8f7f; border:1px solid #472b2b;
            border-radius:4px; padding:1px 5px; }
        .cdg-clean { font-size:11.5px; color:#5ee0a0; margin-top:7px; }
        .cdg-issue { border-left:3px solid #444; background:#181b20; border-radius:0 6px 6px 0;
            padding:7px 10px; margin-top:6px; font-size:11.5px; line-height:1.6; }
        .cdg-issue.fatal { border-left-color:#ff7a6b; }
        .cdg-issue.warn { border-left-color:#ffd93d; }
        .cdg-issue.tip { border-left-color:#6ba8d8; }
        .cdg-issue .t { font-weight:bold; color:#fff; }
        .cdg-issue .w { display:block; color:#96a0ab; margin-top:2px; }
        .cdg-issue code { background:#0b0d10; border:1px solid #262a31; border-radius:4px;
            padding:1px 5px; font-size:10.5px; color:#ffd93d; }
        .cdg-jump { margin-top:7px; border:1px solid #2f333a; background:#1a1d22; color:#aeb4bd;
            border-radius:6px; font-size:11px; padding:4px 9px; cursor:pointer; }
        .cdg-jump:hover { color:#fff; border-color:#5ee0a0; }

        .cdg-btn { width:100%; padding:10px; margin-top:9px; border:none; border-radius:8px;
            font-weight:bold; font-size:13px; cursor:pointer; background:#1CC356; color:#04220f; }
        .cdg-btn.s { background:#1c2027; color:#c3cad3; }
        .cdg-empty { color:#8a929c; font-size:12.5px; line-height:1.75; padding:16px 2px; }
        .cdg-manual textarea { width:100%; box-sizing:border-box; height:130px; margin-top:9px; padding:9px;
            background:#0b0d10; border:1px solid #262a31; border-radius:7px; color:#e6e8ec;
            font-size:11.5px; font-family:monospace; outline:none; resize:vertical; }
        .cdg-note { font-size:11px; color:#6e757e; line-height:1.65; margin-top:12px; }
    `);

    /* ===================== 패널 ===================== */
    let panel;

    function build() {
        panel = document.createElement('div');
        panel.id = 'cdg-panel';
        panel.innerHTML = `
            <div class="cdg-head">
                <b>제작 지침 점검</b>
                <button class="cdg-mini" id="cdg-run">다시 점검</button>
                <button class="cdg-mini" id="cdg-close">✕</button>
            </div>
            <div class="cdg-body" id="cdg-body"></div>
        `;
        document.body.appendChild(panel);
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            panel.addEventListener(t, e => e.stopPropagation()));

        panel.querySelector('#cdg-close').addEventListener('click', () => {
            panel.classList.remove('on');
            cdDockOffset(0);
        });
        panel.querySelector('#cdg-run').addEventListener('click', render);
    }

    function render() {
        const body = panel.querySelector('#cdg-body');
        const fields = collectFields();

        if (!isEditPage(fields) || fields.length === 0) {
            body.innerHTML = `
                <div class="cdg-empty">
                    제작 화면의 입력칸을 찾지 못했습니다.<br>
                    <b>만들기 → 캐릭터 편집</b> 화면(프로필 / 에피소드 탭)을 열고 다시 점검을 눌러주세요.<br><br>
                    탭마다 입력칸이 따로 그려지므로, <b>탭을 옮긴 뒤 각각 점검</b>하면 그 탭의 항목까지 함께 확인됩니다.
                </div>
                <div class="cdg-manual">
                    <div style="font-size:12px;color:#8a929c;">또는 점검할 지침 텍스트를 직접 붙여넣으세요.</div>
                    <textarea id="cdg-manual-in" placeholder="캐릭터 설명 / 세계관 / 에피소드 내용 등">${esc(cfg.lastManual || '')}</textarea>
                    <button type="button" class="cdg-btn" id="cdg-manual-go">이 텍스트 점검</button>
                </div>`;
            body.querySelector('#cdg-manual-go').addEventListener('click', () => {
                const v = body.querySelector('#cdg-manual-in').value;
                cfg.lastManual = v.slice(0, 40000);
                GM_setValue(CFG_KEY, cfg);
                renderResult(body, [{ el: null, id: '', name: '붙여넣은 텍스트', required: false, value: v, limit: 0 }], true);
            });
            return;
        }

        renderResult(body, fields, false);
    }

    function renderResult(body, fields, manual) {
        const per = fields.map(f => ({ f, issues: checkField(f) }));
        const cross = manual ? [] : crossCheck(fields);

        const all = per.reduce((a, p) => a.concat(p.issues), []).concat(cross);
        const fatal = all.filter(i => i.level === 'fatal').length;
        const warn = all.filter(i => i.level === 'warn').length;
        const tip = all.filter(i => i.level === 'tip').length;
        const score = Math.max(0, 100 - fatal * 12 - warn * 5 - tip * 2);
        const sCls = score >= 85 ? 'cdg-good' : (score >= 60 ? 'cdg-mid' : 'cdg-bad');

        const pr = manual ? null : progress(fields);

        body.innerHTML = `
            ${pr ? `
            <div class="cdg-prog">
                <div class="cdg-score ${sCls}">${score}<span style="font-size:11px;color:#6e757e;font-weight:400;"> /100</span></div>
                <div class="cdg-bars">
                    ${Array.from({ length: pr.total }, (_, i) =>
                        `<div class="cdg-seg ${i < pr.done ? 'on' : ''}"></div>`).join('')}
                </div>
                <div class="cdg-prog-t">핵심 ${pr.done}/${pr.total}</div>
                <div class="cdg-prog-s">
                    ${progressWord(pr.done, pr.total)}
                    ${pr.missing.length ? `<br>남은 항목: <b style="color:#ff8f7f">${pr.missing.join(', ')}</b>` : ''}
                    <br><span style="color:#ff7a6b">치명 ${fatal}</span> ·
                    <span style="color:#ffd93d">경고 ${warn}</span> ·
                    <span style="color:#6ba8d8">제안 ${tip}</span>
                </div>
            </div>` : `
            <div class="cdg-prog">
                <div class="cdg-score ${sCls}">${score}<span style="font-size:11px;color:#6e757e;font-weight:400;"> /100</span></div>
                <div class="cdg-prog-t">붙여넣은 텍스트 점검</div>
                <div class="cdg-prog-s">
                    <span style="color:#ff7a6b">치명 ${fatal}</span> ·
                    <span style="color:#ffd93d">경고 ${warn}</span> ·
                    <span style="color:#6ba8d8">제안 ${tip}</span>
                </div>
            </div>`}

            ${cross.length ? `
            <div class="cdg-card">
                <div class="cdg-card-top"><span class="cdg-name">항목 사이의 문제</span></div>
                ${cross.map(i => issueHtml(i)).join('')}
            </div>` : ''}

            ${per.map((p, idx) => `
            <div class="cdg-card">
                <div class="cdg-card-top">
                    <span class="cdg-name">${esc(p.f.name)}</span>
                    ${p.f.required ? '<span class="cdg-req">필수</span>' : ''}
                    <span class="cdg-count">${p.f.value.length.toLocaleString()}${p.f.limit ? ' / ' + p.f.limit.toLocaleString() : '자'}</span>
                </div>
                ${p.issues.length === 0
                    ? '<div class="cdg-clean">✅ 걸리는 게 없습니다</div>'
                    : p.issues.map(i => issueHtml(i)).join('')}
                ${p.f.el ? `<button type="button" class="cdg-jump" data-i="${idx}">이 입력칸으로 이동</button>` : ''}
            </div>`).join('')}

            <button type="button" class="cdg-btn s" id="cdg-copy">점검 결과 복사</button>

            <div class="cdg-note">
                한도(N / M)는 케덕 화면에 표시된 값을 그대로 읽어옵니다. 케덕이 한도를 바꾸면 자동으로 따라갑니다.<br>
                탭마다 입력칸이 따로 그려지므로, 프로필·에피소드·콘텐츠·예시 대화 탭을 각각 열고 점검하면 빠짐없이 볼 수 있습니다.<br>
                HTML(소개란·코멘트란) 점검은 6번 스크립트에서 합니다.
            </div>
        `;

        body.querySelectorAll('.cdg-jump').forEach(b => {
            b.addEventListener('click', () => {
                const t = per[+b.dataset.i].f.el;
                if (!t) return;
                t.scrollIntoView({ behavior: 'smooth', block: 'center' });
                t.focus();
                const old = t.style.outline;
                t.style.outline = '2px solid #1CC356';
                setTimeout(() => { t.style.outline = old; }, 1600);
            });
        });

        body.querySelector('#cdg-copy').addEventListener('click', () => {
            const lines = ['=== 케덕 제작 지침 점검 ==='];
            if (pr) lines.push(`핵심 ${pr.done}/${pr.total} · 점수 ${score}/100`);
            lines.push(`치명 ${fatal} / 경고 ${warn} / 제안 ${tip}`, '');
            cross.forEach(i => lines.push(`[항목 사이][${i.level}] ${i.title} - ${i.why}`));
            per.forEach(p => {
                lines.push(`--- ${p.f.name} (${p.f.value.length}${p.f.limit ? '/' + p.f.limit : ''}) ---`);
                if (!p.issues.length) lines.push('  이상 없음');
                p.issues.forEach(i => lines.push(`  [${i.level}] ${i.title} - ${i.why}`));
            });
            copy(lines.join('\n'));
        });
    }

    function issueHtml(i) {
        return `<div class="cdg-issue ${i.level}">
            <span class="t">${esc(i.title)}</span>
            <span class="w">${esc(i.why)}</span>
            ${i.snip ? `<code>${esc(i.snip)}</code>` : ''}
        </div>`;
    }

    function copy(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        ta.remove();
        toast('점검 결과를 복사했습니다');
    }

    function toast(msg) {
        const old = document.getElementById('cdg-toast');
        if (old) old.remove();
        const t = document.createElement('div');
        t.id = 'cdg-toast';
        t.textContent = msg;
        t.style.cssText = 'position:fixed; left:50%; transform:translateX(-50%); bottom:28px;' +
            'background:#1CC356; color:#04220f; padding:9px 18px; border-radius:999px; font-size:12.5px;' +
            'font-weight:bold; z-index:2147483200; box-shadow:0 4px 14px rgba(0,0,0,.5); pointer-events:none;';
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 1900);
    }

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function start() {
        build();
        cdAddLauncher(CD_SLOT, '📋', '제작 지침 점검 — 설명/세계관/에피소드/문체', '#5ee0a0', () => {
            const on = panel.classList.toggle('on');
            cdDockOffset(on ? panel.offsetWidth : 0);
            if (on) render();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
