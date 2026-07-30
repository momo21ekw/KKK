// ==UserScript==
// @name         케덕 6. 제작 점검기 (Prompt Watch 대체)
// @namespace    caveduck-manager
// @version      1.0
// @description  캐릭터 제작물 전체 점검. 케덕 에디터가 실제로 지원하지 않는 태그·CSS 색출, 모바일 깨짐 예측, 모바일 실물 미리보기, 문체 검사, 오타 검수, 위젯 상태창 점검, 글자수 한도 확인.
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const CFG_KEY = 'cdp_cfg';
    let cfg = { previewWidth: 390, lastText: '', ...GM_getValue(CFG_KEY, {}) };

    /* ===================== 케덕 에디터 실제 제약 =====================
       코멘트란·소개란 기준. 이 목록이 이 스크립트의 핵심 가치다.
       Prompt Watch가 안 잡아주는 "케덕에서 실제로 깨지는 것"을 여기서 잡는다. */
    const BANNED_TAGS = ['script', 'iframe', 'svg', 'a', 'form', 'input', 'textarea', 'select',
        'button', 'style', 'link', 'meta', 'base', 'applet', 'object', 'embed', 'math',
        'li', 'ul', 'h1', 'h2', 'head', 'body', 'html'];

    const BANNED_CSS = [
        { re: /(^|[;\s])position\s*:/i, name: 'position', why: '케덕 에디터에서 제거됩니다' },
        { re: /(^|[;\s])(top|left|right|bottom)\s*:/i, name: 'top/left/right/bottom', why: 'position과 함께 제거됩니다' },
        { re: /(^|[;\s])z-index\s*:/i, name: 'z-index', why: '제거됩니다' },
        { re: /display\s*:\s*(inline-)?flex/i, name: 'display:flex', why: 'flexbox 전체가 지원되지 않습니다. margin:0 auto / margin-left:auto 로 정렬하세요' },
        { re: /(^|[;\s])(justify-content|align-items|flex-wrap|flex-direction|gap)\s*:/i, name: 'flex 관련 속성', why: 'flexbox 미지원이라 무시됩니다' },
        { re: /display\s*:\s*(inline-)?grid/i, name: 'display:grid', why: 'grid 레이아웃 미지원' },
        { re: /(^|[;\s])grid-[a-z-]+\s*:/i, name: 'grid-* 속성', why: 'grid 미지원' },
        { re: /(^|[;\s])transform\s*:/i, name: 'transform', why: '미지원' },
        { re: /(^|[;\s])animation[a-z-]*\s*:/i, name: 'animation', why: '미지원' },
        { re: /(^|[;\s])filter\s*:/i, name: 'filter', why: '미지원 (blur/그라디언트 흉내 불가)' },
        { re: /(^|[;\s])overflow[a-z-]*\s*:/i, name: 'overflow', why: '스크롤 관련 속성 미지원. 가로 스크롤 슬라이더는 만들 수 없습니다' },
        { re: /(^|[;\s])opacity\s*:/i, name: 'opacity', why: '미지원. rgba() 색상으로 대체하세요' },
        { re: /var\s*\(\s*--/i, name: 'CSS 변수', why: '미지원. 값을 직접 쓰세요' },
        { re: /(^|[;\s])--[a-z]/i, name: 'CSS 변수 선언', why: '미지원' },
        { re: /linear-gradient|radial-gradient/i, name: '그라디언트', why: '미지원. 색상 블록을 겹쳐 쌓아 흉내내세요' }
    ];

    const TYPOS = [
        ['되요', '돼요'], ['뵈요', '봬요'], ['몇일', '며칠'], ['어떻해', '어떡해'],
        ['금새', '금세'], ['있읍니다', '있습니다'], ['역활', '역할'], ['왠일', '웬일'],
        ['오랫만', '오랜만'], ['뭐에요', '뭐예요'], ['설레임', '설렘'], ['가르키', '가리키'],
        ['희안', '희한'], ['어의없', '어이없'], ['문안하', '무난하'], ['갈께', '갈게'],
        ['할께', '할게'], ['들이키', '들이켜'], ['맞추다시피', '맞다시피'], ['에일리언', '에이리언'],
        ['한웅큼', '한 움큼'], ['부수다시피', '부술 듯이'], ['치루', '치르'], ['개구장이', '개구쟁이']
    ];

    const LIMIT_DESC = 15000;    // 제작자 설명란
    const LIMIT_COMMENT = 30000; // 코멘트란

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
        #cdp-panel {
            display:none; position:fixed; top:0; right:0; bottom:0; width:520px; max-width:98vw;
            background:#12100f; color:#e8e3dc; z-index:2147481200; box-sizing:border-box;
            border-left:1px solid #2e2822; box-shadow:-10px 0 34px rgba(0,0,0,.7);
            flex-direction:column; font-size:13px;
        }
        #cdp-panel.on { display:flex; }
        .cdp-head { display:flex; align-items:center; gap:8px; padding:15px 16px 11px; flex-shrink:0; }
        .cdp-head b { flex:1; font-size:15px; color:#fff; }
        .cdp-mini { border:1px solid #3a322a; background:#1f1a16; color:#b7ada0; border-radius:6px;
            font-size:11.5px; padding:5px 9px; cursor:pointer; }
        .cdp-mini:hover { color:#fff; border-color:#c9a227; }
        .cdp-tabs { display:flex; gap:2px; padding:0 16px; border-bottom:1px solid #241f1a; flex-shrink:0; }
        .cdp-tabs button { border:none; background:transparent; color:#8a8177; font-size:12.5px;
            font-weight:bold; padding:9px 11px; cursor:pointer; border-bottom:2px solid transparent; }
        .cdp-tabs button.on { color:#fff; border-bottom-color:#c9a227; }
        .cdp-body { flex:1; overflow-y:auto; padding:14px 16px 22px; }

        .cdp-src { background:#191512; border:1px solid #2c251f; border-radius:8px; padding:11px; margin-bottom:11px; }
        .cdp-src textarea { width:100%; box-sizing:border-box; height:150px; padding:9px; background:#0d0b0a;
            border:1px solid #342d26; border-radius:6px; color:#e8e3dc; font-size:11.5px;
            font-family:monospace; line-height:1.55; outline:none; resize:vertical; }
        .cdp-src textarea:focus { border-color:#c9a227; }
        .cdp-field-btn { display:block; width:100%; text-align:left; margin:4px 0; padding:7px 9px;
            background:#1c1713; border:1px solid #302821; border-radius:6px; color:#ccc3b6;
            font-size:11.5px; cursor:pointer; }
        .cdp-field-btn:hover { border-color:#c9a227; color:#fff; }
        .cdp-btn { width:100%; padding:10px; margin-top:9px; border:none; border-radius:7px;
            font-weight:bold; font-size:13px; cursor:pointer; background:#c9a227; color:#1a1408; }
        .cdp-btn.s { background:#252017; color:#cfc6b6; }

        .cdp-score-box { background:#191512; border:1px solid #2c251f; border-radius:9px;
            padding:14px; margin-bottom:12px; }
        .cdp-score { font-size:38px; font-weight:800; font-family:monospace; line-height:1; }
        .cdp-good { color:#7ddc8f; } .cdp-mid { color:#e8c84a; } .cdp-bad { color:#ff7a6b; }
        .cdp-counts { font-size:12px; color:#a09689; margin-top:8px; line-height:1.7; }

        .cdp-group { margin-bottom:14px; }
        .cdp-group h4 { font-size:12.5px; color:#c9a227; margin:0 0 7px;
            border-bottom:1px solid #241f1a; padding-bottom:5px; }
        .cdp-item { border-left:3px solid #444; background:#171310; border-radius:0 6px 6px 0;
            padding:9px 11px; margin-bottom:7px; font-size:12px; line-height:1.6; }
        .cdp-item.fatal { border-left-color:#ff7a6b; }
        .cdp-item.warn { border-left-color:#e8c84a; }
        .cdp-item.tip { border-left-color:#6ba8d8; }
        .cdp-item .t { font-weight:bold; color:#fff; }
        .cdp-item .w { color:#a09689; font-size:11.5px; display:block; margin-top:3px; }
        .cdp-item code { background:#0d0b0a; border:1px solid #2b2520; border-radius:4px;
            padding:1px 5px; font-size:11px; color:#e8c84a; word-break:break-all; }
        .cdp-ok { color:#7ddc8f; font-size:12.5px; padding:10px 0; }

        .cdp-prev-bar { display:flex; gap:6px; margin-bottom:10px; align-items:center; }
        .cdp-prev-bar button { border:1px solid #3a322a; background:#1f1a16; color:#b7ada0;
            border-radius:6px; font-size:11.5px; padding:5px 10px; cursor:pointer; }
        .cdp-prev-bar button.on { border-color:#c9a227; color:#fff; }
        #cdp-frame { width:100%; background:#0d0b0a; border:1px solid #2c251f; border-radius:8px; }
        .cdp-note { font-size:11px; color:#7d746a; line-height:1.65; margin-top:12px; }
    `);

    /* ===================== 점검 규칙 ===================== */
    function analyze(html) {
        const issues = [];
        const add = (level, group, title, why, snippet) =>
            issues.push({ level, group, title, why, snippet });

        const text = htmlToText(html);

        /* --- 1. 케덕 에디터 제약 --- */
        let doc = null;
        try { doc = new DOMParser().parseFromString(`<div id="cdp-root">${html}</div>`, 'text/html'); } catch (e) {}
        const root = doc ? doc.getElementById('cdp-root') : null;

        if (root) {
            const usedTags = new Set();
            root.querySelectorAll('*').forEach(el => usedTags.add(el.tagName.toLowerCase()));
            BANNED_TAGS.forEach(t => {
                if (usedTags.has(t)) {
                    add('fatal', '케덕 제약', `<${t}> 태그 사용`,
                        '케덕 에디터가 지우는 태그입니다. 붙여넣으면 그 부분이 사라지거나 통째로 깨집니다.'
                        + (t === 'ul' || t === 'li' ? ' 목록은 <div>에 "• " 를 직접 붙여 만드세요.'
                        : t === 'h1' || t === 'h2' ? ' 제목은 <div style="font-size:18px;font-weight:bold;">로 대체하세요.'
                        : t === 'a' ? ' 링크는 텍스트로만 적어야 합니다.' : ''),
                        `<${t}>`);
                }
            });

            // 인라인 style 값 검사
            root.querySelectorAll('[style]').forEach(el => {
                const st = el.getAttribute('style') || '';
                BANNED_CSS.forEach(rule => {
                    if (rule.re.test(st)) {
                        add('fatal', '케덕 제약', `${rule.name} 사용`, rule.why,
                            st.length > 90 ? st.slice(0, 90) + '…' : st);
                    }
                });
            });

            // 외부 이미지
            root.querySelectorAll('img[src]').forEach(img => {
                const src = img.getAttribute('src') || '';
                if (/^https?:\/\//i.test(src)) {
                    add('warn', '케덕 제약', '외부 이미지 링크',
                        '케덕 소개란/코멘트란에서는 외부 이미지가 막히는 경우가 있습니다. base64로 넣거나 직접 업로드하세요. (위젯은 예외일 수 있음)',
                        src.slice(0, 70));
                }
            });
        }

        // 문자열 단위 검사 (DOM으로는 안 잡히는 것들)
        if (/<!--/.test(html)) {
            add('warn', '케덕 제약', 'HTML 주석 포함',
                '케덕이 주석을 자동 삭제합니다. 구조 표시용이라면 완성본에서는 빼세요.', '<!-- ... -->');
        }
        if (/::(before|after)/i.test(html)) {
            add('fatal', '케덕 제약', '가상요소(::before/::after)',
                '미지원입니다. 실제 요소를 추가해 표현하세요.', '::before / ::after');
        }
        if (/<(style|script)[\s>]/i.test(html)) {
            add('fatal', '케덕 제약', '<style> 또는 <script> 블록',
                '인라인 style 속성만 허용됩니다. 모든 스타일을 각 태그의 style="" 안으로 옮기세요.', '');
        }

        /* --- 2. 모바일 --- */
        if (root) {
            root.querySelectorAll('[style]').forEach(el => {
                const st = el.getAttribute('style') || '';
                const w = st.match(/(?:^|[;\s])(?:min-)?width\s*:\s*(\d+)px/i);
                if (w && +w[1] > 360) {
                    add('warn', '모바일', `고정 너비 ${w[1]}px`,
                        '모바일 화면(보통 360~390px)보다 넓어서 잘립니다. width:100% 또는 clamp(200px,80vw,400px) 형태로 바꾸세요.',
                        `width:${w[1]}px`);
                }
                const fs = st.match(/font-size\s*:\s*(\d+(?:\.\d+)?)px/i);
                if (fs && +fs[1] < 11) {
                    add('warn', '모바일', `글씨 ${fs[1]}px`,
                        '모바일에서 읽기 힘든 크기입니다. 12px 이상을 권장합니다.', `font-size:${fs[1]}px`);
                }
                const pad = st.match(/padding\s*:\s*(\d+)px/i);
                if (pad && +pad[1] > 40) {
                    add('tip', '모바일', `padding ${pad[1]}px`,
                        '모바일에서는 내용 폭이 크게 줄어듭니다. 20px 이하를 권장합니다.', `padding:${pad[1]}px`);
                }
            });
            root.querySelectorAll('table').forEach(t => {
                const st = t.getAttribute('style') || '';
                if (!/table-layout\s*:\s*fixed/i.test(st)) {
                    add('warn', '모바일', 'table에 table-layout:fixed 없음',
                        '좁은 화면에서 열 너비가 제멋대로 벌어집니다. <table style="table-layout:fixed;width:100%"> + <colgroup>으로 비율을 고정하세요.', '<table>');
                }
            });
        }
        const longToken = text.match(/[^\s]{45,}/);
        if (longToken) {
            add('warn', '모바일', '공백 없는 긴 문자열',
                '줄바꿈이 안 되어 화면 밖으로 삐져나갑니다. 중간에 공백을 넣거나 word-break:break-all을 지정하세요.',
                longToken[0].slice(0, 50) + '…');
        }

        /* --- 3. 분량 / 구조 --- */
        const plainLen = text.length;
        if (plainLen === 0) {
            add('fatal', '구조', '내용이 비어 있음', '점검할 텍스트가 없습니다.', '');
        }
        if (html.length > LIMIT_COMMENT) {
            add('fatal', '구조', `HTML 길이 ${html.length.toLocaleString()}자`,
                `코멘트란 한도 ${LIMIT_COMMENT.toLocaleString()}자를 넘었습니다. 잘려서 저장됩니다.`, '');
        } else if (html.length > LIMIT_DESC) {
            add('tip', '구조', `HTML 길이 ${html.length.toLocaleString()}자`,
                `소개란 한도 ${LIMIT_DESC.toLocaleString()}자는 넘었습니다. 코멘트란(${LIMIT_COMMENT.toLocaleString()}자)에는 들어갑니다.`, '');
        }

        /* --- 4. 등장인물 설명 --- */
        const nameLike = text.match(/(?:^|\n)\s*[·•\-*]?\s*([가-힣]{2,4})\s*[:：\-–]\s*/g) || [];
        const headings = (html.match(/font-weight\s*:\s*(bold|[6-9]00)/gi) || []).length;
        // 짧은 조각(세계관 한 블록 등)에까지 잔소리하면 노이즈가 되므로,
        // 전체 소개문 수준의 분량일 때만 인물 설명 유무를 따진다.
        if (plainLen > 400 && nameLike.length === 0 && !/등장|인물|캐릭터|NPC/i.test(text)) {
            add('tip', '내용', '등장인물 설명이 안 보입니다',
                '"이름: 설명" 형태의 인물 소개나 등장인물 항목이 감지되지 않았습니다. 다인물 물이라면 인물별 블록을 넣어주세요.', '');
        }
        if (nameLike.length >= 3 && headings < 2) {
            add('tip', '내용', `인물 ${nameLike.length}명인데 구분 스타일이 약합니다`,
                '인물마다 굵은 제목 + 여백(margin-bottom:15px)으로 블록을 나누면 훨씬 읽기 좋습니다.', '');
        }

        /* --- 5. 위젯 상태창 --- */
        const looksStatus = /상태창|호감도|HP|체력|스탯|게이지|진행도|LV\.?|레벨/i.test(text);
        if (looksStatus) {
            if (root && /display\s*:\s*(inline-)?flex/i.test(html)) {
                add('fatal', '위젯', '상태창을 flex로 배치했습니다',
                    '케덕에서 flex가 죽어 항목이 전부 세로로 쏟아집니다. 2단은 table-layout:fixed + colgroup으로 만드세요.', '');
            }
            if (!/margin-bottom/i.test(html)) {
                add('tip', '위젯', '상태창 항목 간 여백이 없습니다',
                    '각 줄에 margin-bottom:6~10px을 주면 모바일에서 뭉치지 않습니다.', '');
            }
            if (!/border/i.test(html)) {
                add('tip', '위젯', '상태창에 테두리가 없습니다',
                    '두꺼운 보더(8~12px)나 중첩 div 보더로 상태창 영역을 시각적으로 분리하면 좋습니다.', '');
            }
        }

        /* --- 6. 문체 --- */
        const italic = (html.match(/<(i|em)[\s>]/gi) || []).length + (text.match(/\*[^*\n]{2,40}\*/g) || []).length;
        if (italic > 0) {
            add('tip', '문체', `이탤릭 표현 ${italic}곳`,
                '케덕 환경에서는 이탤릭체를 지양하는 편이 읽기 좋습니다. 굵기나 색으로 강조를 대체하세요.', '');
        }
        const sentences = text.split(/(?<=[.!?。…])\s+|\n+/).map(s => s.trim()).filter(s => s.length > 1);
        if (sentences.length) {
            const avgLen = Math.round(sentences.reduce((a, s) => a + s.length, 0) / sentences.length);
            const tooLong = sentences.filter(s => s.length > 150);
            if (avgLen > 110) {
                add('tip', '문체', `문장 평균 ${avgLen}자`,
                    '문장이 전반적으로 깁니다. 모바일에서는 80~100자 정도가 읽기 편합니다.', '');
            }
            if (tooLong.length) {
                add('warn', '문체', `150자 넘는 문장 ${tooLong.length}개`,
                    '한 문장이 너무 길면 모델이 문맥을 흘립니다. 끊어 쓰세요.',
                    tooLong[0].slice(0, 70) + '…');
            }
            // 같은 어미/시작 반복
            const starts = {};
            sentences.forEach(s => {
                const k = s.slice(0, 4);
                starts[k] = (starts[k] || 0) + 1;
            });
            const repeated = Object.entries(starts).filter(([, n]) => n >= 4);
            if (repeated.length) {
                add('tip', '문체', `같은 어구로 시작하는 문장 반복`,
                    `"${repeated[0][0]}..." 로 시작하는 문장이 ${repeated[0][1]}번 나옵니다. 모델이 이 패턴을 따라 씁니다.`, '');
            }
        }

        /* --- 7. 오타 / 표기 --- */
        TYPOS.forEach(([bad, good]) => {
            if (text.includes(bad)) {
                add('warn', '오타', `"${bad}" → "${good}"`, '흔한 표기 오류입니다.', bad);
            }
        });
        if (/[ \t]{2,}/.test(text)) add('tip', '오타', '연속된 공백', '공백이 2칸 이상 붙은 곳이 있습니다.', '');
        if (/\s+[,.!?]/.test(text)) add('tip', '오타', '문장부호 앞 공백', '"단어 ," 처럼 부호 앞에 공백이 있습니다.', '');
        if (/[!?]{3,}/.test(text)) add('tip', '오타', '문장부호 3개 이상 연속', '!!! ??? 같은 표기는 톤을 흐트립니다.', '');
        if (/(?:^|[^ㄱ-ㅎ가-힣])[ㄱ-ㅎㅏ-ㅣ](?:[^ㄱ-ㅎㅏ-ㅣ]|$)/.test(text)) {
            add('warn', '오타', '자모가 홀로 남은 곳', '"ㅇ" 처럼 조립되지 않은 낱자가 섞여 있습니다.', '');
        }
        [['(', ')'], ['[', ']'], ['{', '}'], ['「', '」'], ['『', '』'], ['<', '>']].forEach(([o, c]) => {
            if (o === '<') return; // HTML 태그와 구분이 안 되므로 제외
            const a = (text.match(new RegExp('\\' + o, 'g')) || []).length;
            const b = (text.match(new RegExp('\\' + c, 'g')) || []).length;
            if (a !== b) add('warn', '오타', `${o}${c} 짝이 안 맞습니다`, `여는 것 ${a}개 / 닫는 것 ${b}개`, '');
        });
        const dq = (text.match(/"/g) || []).length;
        if (dq % 2 === 1) add('warn', '오타', '따옴표(")가 홀수 개', '대사 따옴표가 하나 빠졌을 수 있습니다.', '');

        return { issues, plainLen, htmlLen: html.length };
    }

    function htmlToText(html) {
        let t;
        try {
            const d = new DOMParser().parseFromString(html, 'text/html');
            t = d.body.textContent || '';
        } catch (e) {
            t = html.replace(/<[^>]*>/g, ' ');
        }
        // 태그 사이의 들여쓰기가 텍스트로 섞여 나와 "연속 공백" 오탐을 만든다.
        // 줄 앞뒤 공백만 걷어내고, 문장 안의 실제 이중 공백은 그대로 남긴다.
        return t.replace(/\u00a0/g, ' ')
            .split('\n')
            .map(line => line.replace(/^[ \t]+|[ \t]+$/g, ''))
            .join('\n');
    }

    /* ===================== 페이지에서 입력 필드 수집 ===================== */
    // 제작/수정 화면의 textarea 내용을 그대로 가져온다. (Prompt Watch가 붙어 있는 화면)
    function collectFields() {
        const out = [];
        document.querySelectorAll('textarea').forEach((ta, i) => {
            if (ta.closest('#cdp-panel, #cdn-panel')) return;
            const v = ta.value || '';
            if (v.trim().length < 10) return;
            const label = (ta.getAttribute('placeholder') || ta.getAttribute('name') || `입력칸 ${i + 1}`).slice(0, 40);
            out.push({ label, value: v });
        });
        // contenteditable 기반 에디터도 지원
        document.querySelectorAll('[contenteditable="true"]').forEach((el, i) => {
            if (el.closest('#cdp-panel')) return;
            const v = el.innerHTML || '';
            if (v.replace(/<[^>]*>/g, '').trim().length < 10) return;
            out.push({ label: `에디터 ${i + 1}`, value: v });
        });
        return out;
    }

    /* ===================== 패널 ===================== */
    let panel, tab = 'check';

    function build() {
        panel = document.createElement('div');
        panel.id = 'cdp-panel';
        panel.innerHTML = `
            <div class="cdp-head">
                <b>제작 점검기</b>
                <button class="cdp-mini" id="cdp-close">✕</button>
            </div>
            <div class="cdp-tabs">
                <button data-t="check" class="on">점검</button>
                <button data-t="mobile">모바일 미리보기</button>
            </div>
            <div class="cdp-body" id="cdp-body"></div>
        `;
        document.body.appendChild(panel);
        ['mousedown', 'pointerdown', 'click', 'touchstart'].forEach(t =>
            panel.addEventListener(t, e => e.stopPropagation()));

        panel.querySelector('#cdp-close').addEventListener('click', () => panel.classList.remove('on'));
        panel.querySelectorAll('.cdp-tabs button').forEach(b => {
            b.addEventListener('click', () => {
                panel.querySelectorAll('.cdp-tabs button').forEach(x => x.classList.remove('on'));
                b.classList.add('on');
                tab = b.dataset.t;
                render();
            });
        });
    }

    function render() {
        const body = panel.querySelector('#cdp-body');
        if (tab === 'mobile') { renderPreview(body); return; }

        const fields = collectFields();
        body.innerHTML = `
            <div class="cdp-src">
                <div style="font-size:12px;color:#a09689;margin-bottom:7px;">
                    ${fields.length
                        ? `이 화면에서 입력칸 <b style="color:#c9a227">${fields.length}개</b>를 찾았습니다. 눌러서 가져오세요.`
                        : '제작/수정 화면이 아니면 아래에 직접 붙여넣으세요.'}
                </div>
                ${fields.map((f, i) => `<button type="button" class="cdp-field-btn" data-i="${i}">
                    ↓ ${escapeHtml(f.label)} <span style="color:#7d746a">(${f.value.length.toLocaleString()}자)</span></button>`).join('')}
                <textarea id="cdp-input" placeholder="HTML 또는 텍스트를 붙여넣으세요">${escapeHtml(cfg.lastText || '')}</textarea>
                <button type="button" class="cdp-btn" id="cdp-run">전체 점검 실행</button>
            </div>
            <div id="cdp-result"></div>
        `;

        body.querySelectorAll('.cdp-field-btn').forEach(b => {
            b.addEventListener('click', () => {
                body.querySelector('#cdp-input').value = fields[+b.dataset.i].value;
                run();
            });
        });
        body.querySelector('#cdp-run').addEventListener('click', run);

        if (cfg.lastText) run();
    }

    function run() {
        const body = panel.querySelector('#cdp-body');
        const input = body.querySelector('#cdp-input');
        const html = input.value;
        cfg.lastText = html.slice(0, 40000);
        GM_setValue(CFG_KEY, cfg);

        const { issues, plainLen, htmlLen } = analyze(html);
        const fatal = issues.filter(i => i.level === 'fatal').length;
        const warn = issues.filter(i => i.level === 'warn').length;
        const tip = issues.filter(i => i.level === 'tip').length;
        const score = Math.max(0, 100 - fatal * 13 - warn * 5 - tip * 2);
        const cls = score >= 85 ? 'cdp-good' : (score >= 60 ? 'cdp-mid' : 'cdp-bad');

        const groups = ['케덕 제약', '모바일', '위젯', '구조', '내용', '문체', '오타'];
        const res = body.querySelector('#cdp-result');

        res.innerHTML = `
            <div class="cdp-score-box">
                <div class="cdp-score ${cls}">${score}<span style="font-size:13px;color:#7d746a;font-weight:400;"> / 100</span></div>
                <div class="cdp-counts">
                    <span style="color:#ff7a6b;">치명 ${fatal}</span> ·
                    <span style="color:#e8c84a;">경고 ${warn}</span> ·
                    <span style="color:#6ba8d8;">제안 ${tip}</span><br>
                    HTML ${htmlLen.toLocaleString()}자 · 순수 텍스트 ${plainLen.toLocaleString()}자<br>
                    소개란 한도 ${LIMIT_DESC.toLocaleString()} / 코멘트란 한도 ${LIMIT_COMMENT.toLocaleString()}
                </div>
            </div>
            ${issues.length === 0
                ? `<div class="cdp-ok">✅ 걸리는 게 없습니다. 붙여넣어도 괜찮아 보입니다.</div>`
                : groups.map(g => {
                    const list = issues.filter(i => i.group === g);
                    if (!list.length) return '';
                    const order = { fatal: 0, warn: 1, tip: 2 };
                    list.sort((a, b) => order[a.level] - order[b.level]);
                    return `<div class="cdp-group"><h4>${g} (${list.length})</h4>${list.map(i => `
                        <div class="cdp-item ${i.level}">
                            <span class="t">${escapeHtml(i.title)}</span>
                            <span class="w">${escapeHtml(i.why)}</span>
                            ${i.snippet ? `<code>${escapeHtml(i.snippet)}</code>` : ''}
                        </div>`).join('')}</div>`;
                }).join('')}
            <div class="cdp-note">
                판정 기준은 케덕 에디터의 실제 제약(인라인 style만 허용, flex·grid·position·overflow·opacity·transform·filter 미지원,
                일부 태그 자동 삭제, 주석 자동 삭제)입니다. 케덕의 Prompt Watch는 이 부분을 봐주지 않습니다.
            </div>
        `;
    }

    function renderPreview(body) {
        body.innerHTML = `
            <div class="cdp-prev-bar">
                <span style="font-size:11.5px;color:#a09689;">폭</span>
                ${[360, 390, 430, 768].map(w =>
                    `<button type="button" data-w="${w}" class="${cfg.previewWidth === w ? 'on' : ''}">${w}px</button>`).join('')}
            </div>
            <iframe id="cdp-frame" sandbox="allow-same-origin"></iframe>
            <div class="cdp-note">
                점검 탭에 넣은 내용을 실제 모바일 폭으로 그려봅니다. 케덕에서 지원하지 않는 CSS는
                여기서는 브라우저가 처리해 정상으로 보일 수 있으니, <b>깨짐 여부는 점검 탭 결과와 함께</b> 보세요.
            </div>
        `;
        body.querySelectorAll('.cdp-prev-bar button').forEach(b => {
            b.addEventListener('click', () => {
                cfg.previewWidth = +b.dataset.w;
                GM_setValue(CFG_KEY, cfg);
                renderPreview(body);
            });
        });

        const frame = body.querySelector('#cdp-frame');
        frame.style.width = cfg.previewWidth + 'px';
        frame.style.height = '620px';
        frame.style.maxWidth = '100%';

        const html = cfg.lastText || '<div style="color:#888;padding:20px;">점검 탭에서 내용을 먼저 넣어주세요.</div>';
        // 케덕 코멘트란과 비슷한 다크 배경 위에 올려 실제 보이는 모습에 가깝게
        frame.srcdoc = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>html,body{margin:0;padding:12px;background:#111115;color:#e2e8f0;
            font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.6;}
            img{max-width:100%;height:auto;}</style></head><body>${html}</body></html>`;
    }

    function escapeHtml(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function start() {
        build();
        addLauncher('🔍', '제작 점검기 (Prompt Watch 대체)', '#e8c84a', () => {
            const on = panel.classList.toggle('on');
            if (on) render();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
