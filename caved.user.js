// ==UserScript==
// @name         케이브덕 커스텀 매니저
// @namespace    http://tampermonkey.net/
// @version      16.0
// @description  우측 고정 리사이즈 가능한 슬라이드 설정 패널, 메인 배너/섹션 제목 숨기기, 단어경계/포괄 태그 매칭 선택, 제작자 차단(케이브덕 숨김목록 무클릭 자동 수집), 메모 검색/불러오기, 캐릭터 정보 다중 전략 로더, 응답 속도 실측 그래프, 출석 도우미, API 진단 로그
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      status.claude.com
// @connect      status.cloud.google.com
// @connect      caveduck.io
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    const CONFIG_KEY = 'caveduck_premium_manager_config';
    const MEMO_KEY = 'caveduck_premium_manager_memos';
    const HIDDEN_KEY = 'caveduck_harvested_hidden_handles';   // 케이브덕 숨김/차단 목록에서 수집한 핸들 저장소
    const METRICS_KEY = 'caveduck_response_metrics';          // 내 채팅 응답 속도 실측 히스토리
    const RECIPE_KEY = 'caveduck_learned_recipes';            // 스니퍼가 학습한 요청 레시피(출석/차단목록 등)

    // 기본 설정값 (배너 숨기기, 선호 태그, 차단 태그, 투명도 조절)
    const defaultConfig = {
        hideBanner: false,
        preferTags: '',            // 콤마 구분 - 매칭 시 노란색 부드러운 강조 (카드의 제목/소개란만 검사, 제작자명 제외)
        blockedTags: '',           // 콤마 구분 - 매칭 시 투명도 조절 + 번짐 차단 (카드의 제목/소개란만 검사, 제작자명 제외)
        blockedCreators: '',       // 콤마 구분 - 제작자명/슬러그 매칭 시 카드 자체를 완전 비표시
        preferBroadMatch: false,   // false: 단어 단위 정확 매칭만, true: 제목/소개란 부분일치까지 포괄
        blockedBroadMatch: false,  // 위와 동일 (불호 태그용)
        blockedOpacity: 50,        // 블라인드 반투명도 기본값 (50%)
        panelOpacity: 95,          // 커스텀 매니저 창 투명도 기본값 (95%)
        panelWidth: 420,           // 커스텀 매니저 창 너비 기본값(px), 드래그로 조절 가능
        charInfoPanelWidth: 380,   // 채팅방 캐릭터 정보 사이드 패널 너비 기본값(px)
        showCharInfoPanel: true,   // 채팅방 캐릭터 정보 사이드 패널 사용 여부
        syncCaveduckHidden: true,  // 케이브덕 "차단·숨김 관리" 창이 열릴 때 무클릭 자동 수집
        autoPaginateSync: false,   // 자동 수집 시 페이지네이션까지 스크립트가 넘길지 (기본 꺼둠 - 수동 이동이 더 안전)
        metricsEnabled: true,      // 내 채팅 응답 속도 실측 기록 사용 여부
        autoAttendance: false      // 학습된 출석 요청을 하루 1회 자동 재생
    };

    // ===================== 페이지 네트워크 스니퍼 =====================
    // 이 스크립트의 4개 기능(캐릭터 정보 / 차단목록 / 출석 / 응답속도)은 모두
    // "케이브덕이 실제로 어떤 API를 쓰는지"를 알아야 동작한다. HTML 클래스명을 추측해서
    // 긁는 방식은 사이트가 조금만 바뀌어도 전부 깨지므로, 페이지 자신이 보내는
    // fetch / XMLHttpRequest 를 관찰해서 실제 엔드포인트와 응답을 그대로 확보한다.
    //
    // document-start 시점에 후킹해야 초기 로딩 요청까지 잡을 수 있어 @run-at을 옮겼다.
    const netLog = [];              // 최근 요청 기록 (진단 탭에 표시)
    const MAX_NET_LOG = 80;
    const jsonCache = [];           // JSON 본문까지 보관한 기록 (기능들이 여기서 데이터를 꺼내 씀)
    const MAX_JSON_CACHE = 40;
    let learnedRecipes = {};        // { attendance: {...}, hiddenList: {...} }

    const INTEREST = {
        character: /(character|persona|profile)/i,
        talk: /(talk|chat|room|conversation|message|completion|stream|generate)/i,
        hidden: /(hidden|hide|block|mute|ban)/i,
        attendance: /(attend|checkin|check-in|daily|reward|point|mission|stamp)/i
    };

    function classifyUrl(url) {
        const tags = [];
        for (const key in INTEREST) {
            if (INTEREST[key].test(url)) tags.push(key);
        }
        return tags;
    }

    function pushNetLog(entry) {
        netLog.unshift(entry);
        if (netLog.length > MAX_NET_LOG) netLog.length = MAX_NET_LOG;
    }

    function pushJsonCache(entry) {
        jsonCache.unshift(entry);
        if (jsonCache.length > MAX_JSON_CACHE) jsonCache.length = MAX_JSON_CACHE;
    }

    // 요청 헤더를 평면 객체로 정규화 (나중에 GM_xmlhttpRequest로 같은 요청을 재현할 때 필요)
    function normalizeHeaders(input, init) {
        const out = {};
        try {
            const collect = (h) => {
                if (!h) return;
                if (typeof h.forEach === 'function' && !Array.isArray(h)) {
                    h.forEach((v, k) => { out[String(k).toLowerCase()] = String(v); });
                } else if (Array.isArray(h)) {
                    h.forEach(pair => { if (pair && pair.length === 2) out[String(pair[0]).toLowerCase()] = String(pair[1]); });
                } else if (typeof h === 'object') {
                    for (const k in h) out[String(k).toLowerCase()] = String(h[k]);
                }
            };
            if (input && typeof input === 'object' && input.headers) collect(input.headers);
            if (init && init.headers) collect(init.headers);
        } catch (e) { /* 헤더 수집 실패는 치명적이지 않음 */ }
        return out;
    }

    // 재현 가능한 "레시피"로 저장. 인증 헤더(Authorization 등)가 포함되므로
    // GM 저장소(로컬)에만 두고 외부로 절대 전송하지 않는다.
    function learnRecipe(kind, recipe) {
        learnedRecipes[kind] = recipe;
        try { GM_setValue(RECIPE_KEY, learnedRecipes); } catch (e) { /* 저장 실패 무시 */ }
    }

    function recordResult(kind, url, method, headers, bodyText, status, timing) {
        const tags = classifyUrl(url);
        pushNetLog({
            ts: Date.now(), url, method, status,
            tags, ttfb: timing && timing.ttfb, total: timing && timing.total,
            bytes: bodyText ? bodyText.length : 0
        });

        if (!bodyText) return;

        // JSON 응답만 캐시에 담는다 (HTML/이미지 등은 의미가 없음)
        let json = null;
        const trimmed = bodyText.slice(0, 400000);
        if (/^\s*[[{]/.test(trimmed)) {
            try { json = JSON.parse(trimmed); } catch (e) { json = null; }
        }
        if (json) pushJsonCache({ ts: Date.now(), url, method, tags, json });

        // 차단/숨김 목록 엔드포인트를 발견하면 재현 레시피로 학습해 둔다
        if (tags.includes('hidden') && json) {
            learnRecipe('hiddenList', { url, method: method || 'GET', headers });
        }
        // 출석/보상 계열은 POST 요청일 때만 의미가 있다
        if (tags.includes('attendance') && (method || '').toUpperCase() !== 'GET') {
            learnRecipe('attendance', { url, method: method.toUpperCase(), headers, body: null });
        }
    }

    // 채팅 응답 스트리밍 요청은 응답 속도 실측 대상
    function maybeRecordMetric(url, timing, bodyLength) {
        if (!config || config.metricsEnabled === false) return;
        if (!timing || !timing.ttfb) return;
        if (!INTEREST.talk.test(url)) return;
        if (bodyLength < 40) return; // 핑/폴링성 짧은 응답 제외

        const cps = timing.total > 0 ? Math.round((bodyLength / timing.total) * 1000) : 0;
        metrics.push({
            ts: Date.now(),
            ttfb: Math.round(timing.ttfb),
            total: Math.round(timing.total),
            chars: bodyLength,
            cps
        });
        if (metrics.length > 200) metrics.splice(0, metrics.length - 200);
        try { GM_setValue(METRICS_KEY, metrics); } catch (e) { /* 무시 */ }
        scheduleMetricsRender();
    }

    function installNetworkSniffer() {
        let W;
        try {
            W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
        } catch (e) {
            W = window;
        }

        // ---- fetch 후킹 ----
        try {
            const origFetch = W.fetch;
            if (typeof origFetch === 'function' && !origFetch.__cdHooked) {
                const hooked = function (input, init) {
                    const url = typeof input === 'string' ? input : (input && input.url) || '';
                    const method = (init && init.method) || (input && input.method) || 'GET';
                    const headers = normalizeHeaders(input, init);
                    const started = (W.performance || performance).now();

                    const p = origFetch.apply(this, arguments);
                    if (!url || !p || typeof p.then !== 'function') return p;

                    return p.then((res) => {
                        const ttfb = (W.performance || performance).now() - started;
                        try {
                            const ct = (res.headers && res.headers.get('content-type')) || '';
                            const interesting = classifyUrl(url).length > 0;
                            if (interesting && res.clone) {
                                res.clone().text().then((text) => {
                                    const total = (W.performance || performance).now() - started;
                                    const timing = { ttfb, total };
                                    if (/json|text|event-stream/i.test(ct) || !ct) {
                                        recordResult('fetch', url, method, headers, text, res.status, timing);
                                    } else {
                                        recordResult('fetch', url, method, headers, null, res.status, timing);
                                    }
                                    maybeRecordMetric(url, timing, text ? text.length : 0);
                                }).catch(() => {});
                            } else {
                                recordResult('fetch', url, method, headers, null, res.status, { ttfb, total: ttfb });
                            }
                        } catch (e) { /* 관찰 실패가 원래 요청을 깨뜨려선 안 됨 */ }
                        return res;
                    });
                };
                hooked.__cdHooked = true;
                W.fetch = hooked;
            }
        } catch (e) {
            console.warn('[케이브덕 매니저] fetch 후킹 실패:', e);
        }

        // ---- XMLHttpRequest 후킹 ----
        try {
            const XHR = W.XMLHttpRequest;
            if (XHR && XHR.prototype && !XHR.prototype.__cdHooked) {
                const origOpen = XHR.prototype.open;
                const origSend = XHR.prototype.send;
                const origSetHeader = XHR.prototype.setRequestHeader;

                XHR.prototype.open = function (method, url) {
                    this.__cdMethod = method;
                    this.__cdUrl = url;
                    this.__cdHeaders = {};
                    return origOpen.apply(this, arguments);
                };
                XHR.prototype.setRequestHeader = function (k, v) {
                    try { if (this.__cdHeaders) this.__cdHeaders[String(k).toLowerCase()] = String(v); } catch (e) {}
                    return origSetHeader.apply(this, arguments);
                };
                XHR.prototype.send = function (body) {
                    const started = (W.performance || performance).now();
                    const url = this.__cdUrl || '';
                    const method = this.__cdMethod || 'GET';
                    const headers = this.__cdHeaders || {};

                    if (url && classifyUrl(url).length > 0) {
                        this.addEventListener('loadend', () => {
                            try {
                                const total = (W.performance || performance).now() - started;
                                let text = null;
                                try { text = (this.responseType === '' || this.responseType === 'text') ? this.responseText : null; } catch (e) { text = null; }
                                const timing = { ttfb: total, total };
                                recordResult('xhr', url, method, headers, text, this.status, timing);
                                maybeRecordMetric(url, timing, text ? text.length : 0);

                                // 출석 계열은 요청 본문까지 있어야 재현 가능
                                if (classifyUrl(url).includes('attendance') && String(method).toUpperCase() !== 'GET') {
                                    learnRecipe('attendance', {
                                        url, method: String(method).toUpperCase(), headers,
                                        body: typeof body === 'string' ? body : null
                                    });
                                }
                            } catch (e) { /* 무시 */ }
                        });
                    }
                    return origSend.apply(this, arguments);
                };
                XHR.prototype.__cdHooked = true;
            }
        } catch (e) {
            console.warn('[케이브덕 매니저] XHR 후킹 실패:', e);
        }
    }

    // 기본 메모 목록 프리셋 제공
    const defaultMemos = [
        {
            id: 'preset-1',
            title: '대사 반복 금지 OOC',
            content: 'OOC: PC의 대사나 행동을 또 앵무새마냥 언급하지마세요. PC의 모든 행위는 PC를 연기하는 사용자가 직접 서술합니다. NPC가 PC의 행동 and 감정을 멋대로 왜곡하고 과대해석하지않습니다',
            date: '2026-03-01 22:56'
        },
        {
            id: 'preset-2',
            title: '이야기 부드러운 전개 유도',
            content: 'OOC: 대화를 급하게 끝내려 하지 말고, 주변 환경 묘사와 대화 사이의 여백을 충분히 살려 천천히 묘사하세요.',
            date: '2026-03-02 11:30'
        }
    ];

    let config = { ...defaultConfig, ...GM_getValue(CONFIG_KEY, {}) };
    let memos = GM_getValue(MEMO_KEY, defaultMemos);
    let metrics = GM_getValue(METRICS_KEY, []);                  // 응답 속도 실측 히스토리
    let harvestedHandles = GM_getValue(HIDDEN_KEY, []);          // 케이브덕 숨김/차단 목록에서 수집한 핸들
    let stats = { total: 0, masked: 0, highlight: 0 };
    let memoSearchQuery = '';   // 메모 검색창 현재 입력값
    let chipRenderers = {};    // configKey별 칩 UI 재렌더 함수 저장소 (외부 함수에서 동기화 후 갱신용)
    let editingMemoId = null;  // 현재 "불러오기"로 수정 중인 메모 ID (null이면 신규 작성 모드)
    let updateTimeout = null;

    learnedRecipes = GM_getValue(RECIPE_KEY, {}) || {};

    // 공식 케이브덕 전체 태그 사전 (탐지 정확도 보정을 위한 전역 데이터베이스)
    const CAVEDUCK_OFFICIAL_TAGS = [
        "남성", "여성", "오리지널 캐릭터", "2차 창작", "다수 인물", "시뮬레이터", "스토리", "어시스턴트", "수익화 제한",
        "남자친구", "여자친구", "연인", "플러팅", "친구", "첫사랑", "짝사랑", "동거", "연상", "연하", "애증", "소꿉친구",
        "가족", "교육", "순애", "구원", "후회", "복수", "소유욕", "참교육", "중년", "로맨스", "판타지", "현대판타지", "이세계",
        "느와르", "코미디", "힐링", "액션", "공포", "모험", "조난", "재난", "방탈출", "던전", "역사", "신화", "SF", "무협",
        "동양풍", "서양풍", "TS물", "BL", "백합", "정치물", "일상", "현대", "변신", "고스", "미스터리", "아카데미", "학원물",
        "일진", "기사", "황제", "마법사", "귀족", "탐정", "괴물", "오피스", "메이드", "집사", "밀리터리", "버튜버", "근육",
        "빙의", "비밀", "스포츠", "수영복", "마피아", "헌터", "제복", "경영", "배틀", "속박", "LGBTQ+", "베어", "츤데레",
        "쿨데레", "얀데레", "다정", "순정", "능글", "히어로/히로인", "빌런", "음침", "소심", "햇살", "까칠", "무뚝뚝", "게임",
        "애니메이션", "영화 & 티비", "책", "유명인", "코스프레", "동화", "천사", "악마", "요정", "귀신", "엘프", "오크",
        "몬무스", "뱀파이어", "외계인", "로봇", "동물", "퍼리", "공모전 당선작", "제17회 공모전", "제16회 공모전", "제15회 공모전",
        "제14회 공모전", "제13회 공모전", "제12회 공모전", "제11회 공모전", "25.07 공모전", "25.06 공모전", "2025.05 공모전 당선작",
        "25.04 공모전", "25.03 공모전", "25.01 공모전", "24.12 공모전", "24.10 공모전", "24.09 공모전", "24.08 공모전",
        "욕망", "수치", "집착", "유혹", "오메가버스", "센티넬버스", "고어물", "톰보이", "펨보이", "오지콤", "통통한", "BBW",
        "하렘", "역하렘", "NTR", "하드코어", "보어물", "마이크로/매크로", "바디 인플레이션", "방귀", "실험체", "스캇", "발",
        "도미넌트", "마조히스트", "새디스트", "서브미시브", "서큐버스", "인큐버스", "후타나리", "벌레", "촉수"
    ];

    // 카드 안에서 "제작자명" 영역과 "본문(제목·소개)" 영역을 분리해서 텍스트를 추출.
    // 실제 카드 구조(2026-06 기준):
    //   제목   -> div.truncate.leading-tight.font-bold
    //   소개   -> div.text-dgray-400.truncate.text-xs
    //   제작자 -> span.text-creator (일반 제작자) 또는 span.text-official-creator (공식 제작자)
    // 카드 목록 화면에는 태그 칩이 별도로 렌더링되지 않으므로, "본문"은 제목+소개로 한정한다.
    function splitCardText(card) {
        const titleEl = card.querySelector('.truncate.leading-tight.font-bold');
        const descEl = card.querySelector('.text-dgray-400.truncate.text-xs');
        const creatorEl = card.querySelector('.text-creator, .text-official-creator');

        const bodyText = [titleEl, descEl]
            .filter(Boolean)
            .map(el => el.textContent.trim())
            .join(' ')
            .toLowerCase();

        const creatorText = creatorEl ? creatorEl.textContent.trim().toLowerCase() : '';

        return { creator: creatorText, body: bodyText };
    }

    // 카드 하단(썸네일 이미지 영역)에 "어떤 필터에 의해 강조/차단되었는지" 보여주는 작은 뱃지를 부착.
    // 썸네일 컨테이너(.relative.aspect-[4/5])가 이미 position:relative이므로 그 안에 붙인다.
    function attachFilterBadge(card, type, matchedTerms) {
        let badge = card.querySelector('.cd-filter-badge');
        if (badge) badge.remove();
        if (!matchedTerms || matchedTerms.length === 0) return;

        const thumb = card.querySelector('.relative.aspect-\\[4\\/5\\]') || card.querySelector('[class*="aspect-"]') || card;

        badge = document.createElement('div');
        badge.className = 'cd-filter-badge ' + (type === 'highlight' ? 'cd-filter-badge-highlight' : type === 'blocked-tag' ? 'cd-filter-badge-blocked' : 'cd-filter-badge-creator');

        const label = type === 'highlight' ? '강조' : type === 'blocked-tag' ? '태그차단' : '제작자차단';
        badge.innerText = `${label}: ${matchedTerms.join(', ')}`;

        const computedPos = window.getComputedStyle(thumb).position;
        if (computedPos === 'static') {
            thumb.style.position = 'relative';
        }
        thumb.appendChild(badge);
    }
    function saveConfig(patch) {
        config = { ...config, ...patch };
        GM_setValue(CONFIG_KEY, config);
        applyAll();
    }

    function saveMemos() {
        GM_setValue(MEMO_KEY, memos);
    }

    const CD_STYLES = `
        /* 우측 중간에 고정되는 설정 토글 탭 (스케치 반영) */
        #cd-toggle-btn {
            position: fixed; top: 40%; right: 0; transform: translateY(-50%);
            background: #FFD700; color: #111; border: none;
            border-radius: 14px 0 0 14px; width: 44px; height: 75px;
            font-size: 24px; cursor: pointer; z-index: 999990;
            box-shadow: -3px 2px 15px rgba(0,0,0,0.5);
            display: flex; align-items: center; justify-content: center;
            transition: all 0.2s ease-in-out;
        }
        #cd-toggle-btn:hover { background: #ffe23d; transform: translateY(-50%) scaleX(1.1); }

        /* 뒷배경 블러 처리 */
        #cd-overlay {
            display: none; position: fixed; inset: 0;
            background: rgba(0,0,0,0.6); z-index: 999991;
            backdrop-filter: blur(4px);
        }

        /* 탭 구조가 결합된 프리미엄 우측 고정 슬라이드 패널 */
        #cd-panel-container {
            display: none; position: fixed; top: 0; right: 0; bottom: 0;
            width: var(--cd-panel-width, 440px); max-width: 95vw; background: #111115; color: #eee;
            box-shadow: -10px 0 40px rgba(0,0,0,0.8); z-index: 999992;
            box-sizing: border-box; border-left: 1px solid #2a2a35;
            font-family: inherit;
            /* 사용자 창 투명도 변수 바인딩 */
            opacity: var(--cd-panel-opacity-val, 0.95);
            backdrop-filter: blur(12px);
            transition: opacity 0.2s ease;
        }
        #cd-panel-resize-handle {
            position: absolute; top: 0; left: -4px; width: 8px; height: 100%; cursor: ew-resize; z-index: 999993;
        }
        #cd-panel-resize-handle:hover { background: rgba(255, 215, 0, 0.25); }
        
        /* 세로 배치형 탭 바 (좌측 영역) */
        #cd-tab-bar {
            width: 75px; background: #0b0b0e; border-right: 1px solid #22222b;
            height: 100%; float: left; display: flex; flex-direction: column;
            align-items: center; padding-top: 20px; gap: 15px; box-sizing: border-box;
        }
        .cd-tab-btn {
            width: 55px; height: 55px; border-radius: 12px; border: none;
            background: transparent; color: #888; font-size: 11px; font-weight: bold;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            cursor: pointer; gap: 4px; transition: all 0.2s ease;
        }
        .cd-tab-btn svg { width: 20px; height: 20px; stroke: currentColor; fill: none; }
        .cd-tab-btn:hover { color: #fff; background: rgba(255,255,255,0.05); }
        .cd-tab-btn.active { color: #FFD700; background: rgba(255,215,0,0.08); }

        /* 설정 설정 및 메모 표시 영역 (우측 영역) */
        #cd-panel-body {
            margin-left: 75px; height: 100%; display: flex; flex-direction: column; box-sizing: border-box;
        }
        .cd-tab-content {
            display: none; padding: 25px 20px; overflow-y: auto; flex-grow: 1; box-sizing: border-box;
        }
        .cd-tab-content.active { display: block; }

        /* 헤더 장식 */
        .cd-panel-header {
            font-size: 18px; font-weight: 800; color: #fff; margin-bottom: 22px;
            border-left: 4px solid #FFD700; padding-left: 12px; line-height: 1.2;
        }
        .cd-section-title {
            font-size: 13px; color: #FFD700; font-weight: bold; margin: 24px 0 12px 0;
            border-bottom: 1px solid #22222b; padding-bottom: 8px;
        }

        /* 폼 요소 디자인 정교화 (조금 더 밝게 수정하여 가시성 확보) */
        .cd-row { display: flex; align-items: center; gap: 12px; margin-bottom: 15px; }
        .cd-row input[type="checkbox"] { width: 18px; height: 18px; cursor: pointer; accent-color: #FFD700; }
        .cd-row label { cursor: pointer; font-size: 13.5px; color: #ddd; font-weight: 500; }
        
        .cd-field { margin-bottom: 20px; }
        .cd-field label { display: block; font-size: 13px; color: #ccc; margin-bottom: 8px; font-weight: bold; }
        .cd-field input[type="text"], .cd-field textarea {
            width: 100%; box-sizing: border-box; padding: 11px 14px;
            background: #1e1e24; color: #fff; border: 1px solid #4a4a5a; border-radius: 8px;
            font-size: 13px; outline: none; transition: all 0.2s;
        }
        .cd-field input[type="text"]:focus, .cd-field textarea:focus { border-color: #FFD700; box-shadow: 0 0 8px rgba(255, 215, 0, 0.25); }
        .cd-help { font-size: 11px; color: #999; margin-top: 6px; display: block; line-height: 1.5; }

        /* 태그 칩 입력 UI (선호 태그 / 차단 태그 / 제작자 차단 공용) */
        .cd-chip-input-box {
            display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
            width: 100%; box-sizing: border-box; padding: 8px 10px; min-height: 44px;
            background: #1e1e24; border: 1px solid #4a4a5a; border-radius: 8px;
            transition: all 0.2s;
        }
        .cd-chip-input-box:focus-within { border-color: #FFD700; box-shadow: 0 0 8px rgba(255, 215, 0, 0.25); }
        .cd-chip-input-box input[type="text"] {
            flex: 1 1 80px; min-width: 80px; border: none !important; background: transparent !important;
            padding: 4px 2px !important; box-shadow: none !important; font-size: 13px;
        }
        .cd-chip-input-box input[type="text"]:focus { box-shadow: none !important; }
        .cd-chip {
            display: inline-flex; align-items: center; gap: 6px;
            background: rgba(255, 215, 0, 0.12); border: 1px solid rgba(255, 215, 0, 0.35);
            color: #FFD700; font-size: 12px; font-weight: bold;
            padding: 4px 6px 4px 10px; border-radius: 999px; white-space: nowrap;
        }
        .cd-chip-remove {
            display: flex; align-items: center; justify-content: center;
            width: 16px; height: 16px; border-radius: 50%; cursor: pointer;
            color: #FFD700; opacity: 0.7; font-size: 12px; line-height: 1;
            background: rgba(255,255,255,0.05);
        }
        .cd-chip-remove:hover { opacity: 1; background: rgba(255, 70, 70, 0.3); color: #fff; }
        /* 차단 계열(태그차단/제작자차단)은 푸른색 톤으로 구분 */
        .cd-chip-block { background: rgba(79, 172, 254, 0.12); border-color: rgba(79, 172, 254, 0.35); color: #4facfe; }
        .cd-chip-block .cd-chip-remove { color: #4facfe; }

        /* 투명도 조절 인터페이스 */
        .cd-opacity-box {
            background: #16161c; border: 1px solid #2d2d3a; border-radius: 10px;
            padding: 15px; margin-top: 15px;
        }
        .cd-slider-container { display: flex; align-items: center; gap: 15px; margin-top: 10px; }
        .cd-slider-container input[type="range"] {
            flex-grow: 1; accent-color: #FFD700; height: 6px; border-radius: 5px; cursor: pointer;
        }
        .cd-opacity-val { font-family: monospace; font-weight: bold; color: #FFD700; min-width: 35px; text-align: right; }

        /* 실시간 통계 디자인 */
        #cd-preview-box {
            background: #16161c; border: 1px solid #2d2d3a; border-radius: 10px;
            padding: 15px; font-size: 12.5px; line-height: 1.9; margin-top: 20px;
        }
        #cd-preview-box b { color: #FFD700; }

        /* 패널 내부 액션 버튼 */
        #cd-panel-actions {
            padding: 15px 20px; background: #0e0e11; border-top: 1px solid #22222b;
            display: flex; gap: 12px; flex-shrink: 0;
        }
        .cd-btn { flex: 1; padding: 12px; border: none; border-radius: 8px; cursor: pointer; font-weight: bold; font-size: 13.5px; transition: all 0.2s; }
        .cd-btn:hover { filter: brightness(1.1); transform: translateY(-1px); }
        .cd-btn-save { background: #FFD700; color: #111; }
        .cd-btn-close { background: #282835; color: #eee; }

        /* =========================================================
           메모 매니저 관련 스타일 (스케치 반영)
           ========================================================= */
        .cd-memo-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px; }
        .cd-memo-add-btn {
            background: #233446; color: #62a3ff; border: 1px dashed #3c5d80;
            border-radius: 8px; padding: 10px; width: 75%; font-weight: bold; cursor: pointer;
            text-align: center; font-size: 12.5px; transition: all 0.2s;
        }
        .cd-memo-add-btn:hover { background: #2b4561; color: #87baff; }
        .cd-memo-reset-btn {
            background: #462326; color: #ff6262; border: 1px solid #6e3538;
            border-radius: 8px; padding: 10px; width: 20%; font-weight: bold; cursor: pointer;
            text-align: center; font-size: 12.5px; transition: all 0.2s;
        }
        .cd-memo-reset-btn:hover { background: #612c30; }

        .cd-memo-card {
            background: #17171c; border: 1px solid #2d2d3a; border-radius: 10px;
            padding: 15px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 10px;
        }
        .cd-memo-card-top { display: flex; justify-content: space-between; align-items: flex-start; }
        .cd-memo-title { font-weight: bold; font-size: 13.5px; color: #fff; }
        .cd-memo-date { font-size: 11px; color: #666; margin-top: 3px; }
        .cd-memo-actions-trigger { cursor: pointer; color: #777; padding: 2px 6px; border-radius: 4px; }
        .cd-memo-actions-trigger:hover { background: #2d2d3a; color: #fff; }
        
        .cd-memo-body { font-size: 12px; color: #aaa; line-height: 1.55; white-space: pre-wrap; word-break: break-all; }
        .cd-memo-btn-row { display: flex; gap: 8px; margin-top: 5px; }
        .cd-memo-action-btn {
            flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px;
            background: #25252d; color: #ddd; border: 1px solid #3c3c4a; border-radius: 6px;
            padding: 8px; font-size: 12px; font-weight: bold; cursor: pointer; transition: all 0.2s;
        }
        .cd-memo-action-btn:hover { background: #32323c; color: #fff; }
        .cd-memo-action-btn svg { width: 14px; height: 14px; stroke: currentColor; fill: none; }

        /* 메모 추가 인라인 다이얼로그 */
        #cd-memo-editor {
            display: none; background: #1c1c24; border: 1px solid #3d3d4e; border-radius: 10px;
            padding: 15px; margin-bottom: 20px; flex-direction: column; gap: 12px;
        }

        /* =========================================================
           강조 & 모자이크 관련 핵심 CSS
           ========================================================= */
        /* 선호 태그 매칭 카드 */
        .cd-highlight-card {
            background: rgba(255, 215, 0, 0.08) !important;
            outline: 2.5px solid #FFD700 !important;
            outline-offset: 1px !important;
            box-shadow: 0 0 20px rgba(255, 215, 0, 0.45) !important;
            border-radius: 16px !important;
            transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1) !important;
        }
        .cd-highlight-card:hover {
            background: rgba(255, 215, 0, 0.12) !important;
            box-shadow: 0 0 26px rgba(255, 215, 0, 0.6) !important;
            transform: scale(1.02);
        }

        /* 차단 태그 매칭 카드 (투명도는 변수로 조작) */
        .cd-tag-masked-card {
            opacity: var(--cd-blocked-opacity, 0.5) !important;
            background: rgba(15, 15, 20, 0.75) !important;
            box-shadow: inset 0 0 15px rgba(0, 0, 0, 0.9) !important;
            border-radius: 14px !important;
            pointer-events: auto !important;
            transition: all 0.35s ease !important;
        }
        
        /* 마스킹 카드 안의 이미지 블러화 */
        .cd-tag-masked-card img {
            filter: blur(16px) grayscale(50%) !important;
            transition: filter 0.3s ease !important;
        }

        /* 제작자 차단: 카드 자체를 완전히 비표시 (계정명까지 전부 안 보이게) */
        .cd-creator-blocked-card {
            display: none !important;
        }

        /* 텍스트 번짐(Glow) 효과 - 원본 글자를 완전히 유령화하고 그림자만 남김 */
        .cd-tag-masked-card .cd-blur-target {
            color: transparent !important;
            text-shadow: 0 0 10px rgba(230, 230, 235, 0.95) !important;
            user-select: none;
            transition: all 0.3s ease !important;
        }

        /* 마우스 오버 시 일시 해제 */
        .cd-tag-masked-card:hover {
            opacity: 0.95 !important;
            background: transparent !important;
            box-shadow: none !important;
        }
        .cd-tag-masked-card:hover img {
            filter: none !important;
        }
        .cd-tag-masked-card:hover .cd-blur-target {
            color: inherit !important;
            text-shadow: none !important;
        }

        /* 필터 매칭 시각화 뱃지 (카드 좌하단에 부착) */
        .cd-filter-badge {
            position: absolute !important; left: 6px; bottom: 6px; z-index: 5;
            font-size: 10px !important; font-weight: bold !important; padding: 3px 8px !important;
            border-radius: 6px !important; line-height: 1.4 !important;
            max-width: calc(100% - 12px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            pointer-events: none !important; box-shadow: 0 1px 4px rgba(0,0,0,0.5) !important;
        }
        .cd-filter-badge-highlight { background: rgba(255, 215, 0, 0.92) !important; color: #111 !important; }
        .cd-filter-badge-blocked { background: rgba(79, 172, 254, 0.92) !important; color: #0a1a2a !important; }
        .cd-filter-badge-creator { background: rgba(255, 70, 70, 0.92) !important; color: #fff !important; }

        /* =========================================================
           캐릭터 정보 사이드 패널
           ========================================================= */
        #cd-charinfo-tab-handle {
            position: fixed !important; top: 50%; right: 0; transform: translateY(-50%);
            z-index: 99970; writing-mode: vertical-rl; text-orientation: mixed;
            display: flex; align-items: center; gap: 6px; padding: 12px 6px;
            background: rgba(30, 30, 36, 0.92); border: 1px solid rgba(255,255,255,0.15); border-right: none;
            border-radius: 10px 0 0 10px; color: #ddd; cursor: pointer; font-size: 12px; font-weight: bold;
            box-shadow: -2px 2px 10px rgba(0,0,0,0.4); transition: all 0.2s ease;
        }
        #cd-charinfo-tab-handle:hover { background: rgba(255, 215, 0, 0.15); color: #FFD700; border-color: #FFD700; }
        #cd-charinfo-tab-handle svg { writing-mode: horizontal-tb; }

        #cd-charinfo-panel {
            position: fixed !important; top: 0; right: -100%; height: 100vh;
            background: #17171c; border-left: 1px solid rgba(255,255,255,0.12);
            box-shadow: -6px 0 24px rgba(0,0,0,0.5); z-index: 99975;
            display: flex; flex-direction: column; transition: right 0.25s ease;
        }
        #cd-charinfo-panel.cd-charinfo-open { right: 0; }
        .cd-charinfo-resize-handle {
            position: absolute; top: 0; left: -4px; width: 8px; height: 100%; cursor: ew-resize; z-index: 5;
        }
        .cd-charinfo-resize-handle:hover { background: rgba(255, 215, 0, 0.25); }
        .cd-charinfo-header {
            display: flex; align-items: center; justify-content: space-between;
            padding: 14px 16px; border-bottom: 1px solid rgba(255,255,255,0.1);
            font-weight: bold; color: #eee; font-size: 14px; flex-shrink: 0;
        }
        .cd-charinfo-header button { background: none; border: none; color: #999; cursor: pointer; font-size: 16px; }
        .cd-charinfo-header button:hover { color: #FFD700; }
        .cd-charinfo-body { flex: 1; overflow-y: auto; padding: 14px 16px; color: #ddd; font-size: 13px; }
        .cd-charinfo-loading, .cd-charinfo-empty { text-align: center; color: #888; padding: 30px 10px; line-height: 1.6; }
        .cd-charinfo-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
        .cd-charinfo-tab-btn {
            background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #bbb;
            font-size: 11.5px; padding: 5px 10px; border-radius: 999px; cursor: pointer;
        }
        .cd-charinfo-tab-btn.active { background: rgba(255, 215, 0, 0.15); border-color: #FFD700; color: #FFD700; }
        .cd-charinfo-pane { display: none; line-height: 1.7; word-break: break-word; }
        .cd-charinfo-pane.active { display: block; }
        .cd-charinfo-pane img { max-width: 100%; }

        /* =========================================================
           서버 알리미 (Claude / Gemini 상태 카드)
           ========================================================= */
        .cd-status-card {
            background: #1c1c22; border: 1px solid #2f2f3a; border-radius: 10px;
            padding: 12px 14px; margin-bottom: 10px;
        }
        .cd-status-card-top { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
        .cd-status-name { font-size: 13px; font-weight: bold; color: #eee; }
        .cd-status-desc { font-size: 12px; color: #999; padding-left: 18px; }
        .cd-status-dot {
            width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0;
            box-shadow: 0 0 6px currentColor;
        }
        .cd-status-dot-loading { background: #666; animation: cd-status-pulse 1.2s infinite ease-in-out; }
        .cd-status-dot-ok { background: #3ddc73; color: #3ddc73; }
        .cd-status-dot-minor { background: #FFD700; color: #FFD700; }
        .cd-status-dot-major { background: #ff4646; color: #ff4646; }
        .cd-status-dot-unknown { background: #888; color: #888; }
        @keyframes cd-status-pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }

        /* =========================================================
           응답 속도 실측 그래프 (내 채팅 기준)
           ========================================================= */
        .cd-metric-box {
            background: #16161c; border: 1px solid #2d2d3a; border-radius: 10px;
            padding: 14px; margin-bottom: 12px;
        }
        .cd-metric-score-row { display: flex; align-items: flex-end; gap: 10px; margin-bottom: 4px; }
        .cd-metric-score { font-size: 34px; font-weight: 800; line-height: 1; font-family: monospace; }
        .cd-metric-score-label { font-size: 12px; color: #999; padding-bottom: 4px; }
        .cd-metric-grade-good { color: #3ddc73; }
        .cd-metric-grade-mid { color: #FFD700; }
        .cd-metric-grade-bad { color: #ff4646; }
        .cd-metric-note { font-size: 11px; color: #777; line-height: 1.5; margin-top: 8px; }

        /* 막대 그래프 - canvas/JS 애니메이션 없이 div 높이만으로 구성 */
        .cd-chart {
            display: flex; align-items: flex-end; gap: 2px; height: 90px;
            background: #101015; border: 1px solid #26262f; border-radius: 8px;
            padding: 8px; margin-top: 10px; overflow: hidden;
        }
        .cd-chart-bar { flex: 1 1 auto; min-width: 2px; border-radius: 2px 2px 0 0; background: #3ddc73; }
        .cd-chart-bar-mid { background: #FFD700; }
        .cd-chart-bar-bad { background: #ff4646; }
        .cd-chart-axis { display: flex; justify-content: space-between; font-size: 10px; color: #666; margin-top: 4px; }
        .cd-metric-table { width: 100%; font-size: 12px; color: #bbb; margin-top: 10px; border-collapse: collapse; }
        .cd-metric-table td { padding: 4px 0; border-bottom: 1px solid #22222b; }
        .cd-metric-table td:last-child { text-align: right; color: #eee; font-family: monospace; }

        /* =========================================================
           진단 / API 로그 탭
           ========================================================= */
        .cd-diag-line {
            font-family: monospace; font-size: 11px; line-height: 1.5;
            padding: 6px 8px; border-bottom: 1px solid #22222b; color: #aaa;
            word-break: break-all;
        }
        .cd-diag-line b { color: #FFD700; }
        .cd-diag-ok { color: #3ddc73; }
        .cd-diag-bad { color: #ff4646; }
        .cd-diag-tag {
            display: inline-block; font-size: 9.5px; padding: 1px 5px; border-radius: 4px;
            background: rgba(79,172,254,0.15); color: #4facfe; margin-right: 4px;
        }
        .cd-step-list { font-size: 12px; line-height: 1.7; color: #bbb; margin-top: 10px; }
        .cd-step-ok::before { content: '✅ '; }
        .cd-step-fail::before { content: '❌ '; }
        .cd-step-skip::before { content: '➖ '; }

        /* 수집된 핸들 목록 */
        .cd-harvest-box {
            background: #101015; border: 1px solid #26262f; border-radius: 8px;
            padding: 10px; margin-top: 8px; font-size: 11.5px; color: #aaa; line-height: 1.8;
            max-height: 140px; overflow-y: auto; word-break: break-all;
        }
        .cd-harvest-pill {
            display: inline-block; background: rgba(255,255,255,0.06); border: 1px solid #2f2f3a;
            border-radius: 999px; padding: 2px 8px; margin: 2px; color: #ccc;
        }
    `;

    // document-start 시점에는 <head>가 아직 없을 수 있으므로, 실패하면 DOM 준비 후 재시도한다.
    let stylesInjected = false;
    function injectStyles() {
        if (stylesInjected) return;
        try {
            GM_addStyle(CD_STYLES);
            stylesInjected = true;
        } catch (e) {
            document.addEventListener('DOMContentLoaded', () => {
                try { GM_addStyle(CD_STYLES); stylesInjected = true; } catch (e2) { console.warn('[케이브덕 매니저] 스타일 주입 실패', e2); }
            }, { once: true });
        }
    }
    injectStyles();

    /* =========================================================
       3. UI 및 탭 기능 설계
       ========================================================= */
    function createUI() {
        const overlay = document.createElement('div');
        overlay.id = 'cd-overlay';
        document.body.appendChild(overlay);

        const btn = document.createElement('button');
        btn.id = 'cd-toggle-btn';
        btn.innerHTML = `🛠`;
        btn.title = '케이브덕 매니저 열기';
        document.body.appendChild(btn);

        // 패널 본체 생성
        const panelContainer = document.createElement('div');
        panelContainer.id = 'cd-panel-container';
        
        panelContainer.innerHTML = `
            <div id="cd-panel-resize-handle"></div>
            <!-- 세로형 탭 인터페이스 (좌측 배치) -->
            <div id="cd-tab-bar">
                <button class="cd-tab-btn active" data-tab="main">
                    <svg viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
                    메인
                </button>
                <button class="cd-tab-btn" data-tab="memo">
                    <svg viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
                    메모
                </button>
                <button class="cd-tab-btn" data-tab="chatroom">
                    <svg viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                    채팅방
                </button>
                <button class="cd-tab-btn" data-tab="myinfo">
                    <svg viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>
                    서버상태
                </button>
                <button class="cd-tab-btn" data-tab="diag">
                    <svg viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                    진단
                </button>
            </div>

            <!-- 영역별 컨텐츠 (우측 배치) -->
            <div id="cd-panel-body">
                
                <!-- 1. 메인 탭 -->
                <div id="cd-tab-main" class="cd-tab-content active">
                    <div class="cd-panel-header">레이아웃 및 태그 필터</div>
                    
                    <div class="cd-row">
                        <input type="checkbox" id="cd-hideBanner" ${config.hideBanner ? 'checked' : ''}>
                        <label for="cd-hideBanner">메인 상단 대형 배너 및 섹션 제목 숨기기</label>
                    </div>

                    <div class="cd-section-title">선호 태그 강조</div>
                    <div class="cd-field">
                        <label>강조할 선호 태그/단어</label>
                        <div class="cd-chip-input-box" id="cd-preferTags-box" data-config-key="preferTags">
                            <input type="text" id="cd-preferTags-input" placeholder="입력 후 Enter">
                        </div>
                        <div class="cd-row" style="margin-top:8px;">
                            <input type="checkbox" id="cd-preferBroadMatch" ${config.preferBroadMatch ? 'checked' : ''}>
                            <label for="cd-preferBroadMatch" style="font-size:12px;">제목과 소개란까지 포함 (체크 시 부분일치까지 포괄적으로 탐지)</label>
                        </div>
                        <span class="cd-help">기본적으로는 <b>태그 단어 그 자체</b>가 정확히 일치할 때만 매칭됩니다. 매칭되면 <b>부드러운 노란색 배경 강조와 글로우 효과</b>로 정갈하게 표시됩니다.</span>
                    </div>

                    <div class="cd-section-title">불호 태그 블라인드</div>
                    <div class="cd-field">
                        <label>블라인드 처리할 태그/단어</label>
                        <div class="cd-chip-input-box" id="cd-blockedTags-box" data-config-key="blockedTags">
                            <input type="text" id="cd-blockedTags-input" placeholder="입력 후 Enter">
                        </div>
                        <div class="cd-row" style="margin-top:8px;">
                            <input type="checkbox" id="cd-blockedBroadMatch" ${config.blockedBroadMatch ? 'checked' : ''}>
                            <label for="cd-blockedBroadMatch" style="font-size:12px;">제목과 소개란까지 포함 (체크 시 부분일치까지 포괄적으로 탐지)</label>
                        </div>
                        <span class="cd-help">기본적으로는 <b>태그 단어 그 자체</b>가 정확히 일치할 때만 매칭됩니다. 매칭되면 카드가 사라지지 않고 반투명도 설정에 따라 형태만 연하게 보이고 글씨는 흐려집니다.</span>
                    </div>

                    <div class="cd-section-title">제작자 차단</div>
                    <div class="cd-field">
                        <label>차단할 제작자명/슬러그</label>
                        <div class="cd-chip-input-box" id="cd-blockedCreators-box" data-config-key="blockedCreators">
                            <input type="text" id="cd-blockedCreators-input" placeholder="입력 후 Enter">
                        </div>
                        <span class="cd-help">일반/공식 제작자 모두 대상이며, 닉네임이 매칭되면 해당 제작자의 카드가 <b>계정명까지 완전히 안 보이게</b> 사라집니다.</span>

                        <div class="cd-section-title" style="margin-top:18px;">케이브덕 숨김/차단 목록 가져오기</div>
                        <div class="cd-row">
                            <input type="checkbox" id="cd-syncCaveduckHidden" ${config.syncCaveduckHidden ? 'checked' : ''}>
                            <label for="cd-syncCaveduckHidden" style="font-size:12px;">숨김/차단 관리 창이 열리면 <b>자동으로</b> 목록 수집</label>
                        </div>
                        <div class="cd-row">
                            <input type="checkbox" id="cd-autoPaginateSync" ${config.autoPaginateSync ? 'checked' : ''}>
                            <label for="cd-autoPaginateSync" style="font-size:12px;">페이지도 스크립트가 자동으로 넘기기 (실험적)</label>
                        </div>
                        <span class="cd-help"><b>이 패널을 클릭할 필요가 없습니다.</b> 케이브덕의 "숨김/차단 관리" 창을 열고 목록을 눈으로 넘기기만 하면, 화면에 보이는 <b>@아이디</b>를 백그라운드에서 계속 주워 모읍니다. 창을 닫아도 수집분은 남습니다. (예전 버전은 이 패널의 버튼을 눌러야 했고, 그 클릭이 케이브덕 창을 닫아버려서 애초에 불가능한 구조였습니다.)</span>

                        <div id="cd-harvest-status" style="font-size:11.5px; color:#888; margin-top:8px;"></div>
                        <div class="cd-harvest-box" id="cd-harvest-box"></div>
                        <div style="display:flex; gap:8px; margin-top:8px;">
                            <button type="button" class="cd-btn cd-btn-save" id="cd-harvest-apply-btn" style="padding:7px; font-size:12px;">⬇ 수집분을 차단목록에 넣기</button>
                            <button type="button" class="cd-btn cd-btn-close" id="cd-harvest-clear-btn" style="padding:7px; font-size:12px; flex:0 0 90px;">수집 비우기</button>
                        </div>
                        <button type="button" class="cd-btn cd-btn-close" id="cd-harvest-api-btn" style="width:100%; margin-top:8px; padding:7px; font-size:12px;">🛰 API로 전체 목록 직접 받아오기 (학습 필요)</button>
                        <span class="cd-help">숨김/차단 관리 창을 <b>한 번이라도</b> 열면 스크립트가 케이브덕의 목록 API 주소를 학습합니다. 그 다음부터는 이 버튼으로 창을 열지 않고도 전체 목록을 한 번에 받아올 수 있습니다.</span>
                        <div id="cd-sync-hidden-result" style="font-size:11.5px; color:#888; margin-top:6px;"></div>
                    </div>

                    <!-- 투명도 제어 슬라이더 (메인 탭 하단 탑재) -->
                    <div class="cd-opacity-box">
                        <label style="font-weight: bold; font-size: 12.5px; color:#ddd;">블라인드 카드 반투명도 조절</label>
                        <div class="cd-slider-container">
                            <span style="font-size:11px; color:#777;">안보이게</span>
                            <input type="range" id="cd-blockedOpacity" min="5" max="100" value="${config.blockedOpacity}">
                            <span style="font-size:11px; color:#777;">잘보이게</span>
                            <span class="cd-opacity-val" id="cd-opacity-val-text">${config.blockedOpacity}%</span>
                        </div>
                    </div>

                    <!-- 커스텀 매니저 전체 창 투명도 제어 슬라이더 -->
                    <div class="cd-opacity-box" style="margin-top: 15px;">
                        <label style="font-weight: bold; font-size: 12.5px; color:#ddd;">매니저 창 투명도 조절</label>
                        <div class="cd-slider-container">
                            <span style="font-size:11px; color:#777;">투명하게</span>
                            <input type="range" id="cd-panelOpacity" min="30" max="100" value="${config.panelOpacity}">
                            <span style="font-size:11px; color:#777;">불투명</span>
                            <span class="cd-opacity-val" id="cd-panel-opacity-text">${config.panelOpacity}%</span>
                        </div>
                    </div>

                    <div id="cd-preview-box">설정을 불러오는 중...</div>
                </div>

                <!-- 2. 메모 탭 -->
                <div id="cd-tab-memo" class="cd-tab-content">
                    <div class="cd-panel-header">자주 사용하는 문구 관리</div>
                    
                    <div class="cd-memo-header">
                        <button class="cd-memo-add-btn" id="cd-memo-show-creator">+ 새 메모 추가</button>
                        <button class="cd-memo-reset-btn" id="cd-memo-clear-all">초기화</button>
                    </div>

                    <!-- 인라인 메모 추가 폼 -->
                    <div id="cd-memo-editor">
                        <div class="cd-field">
                            <label>제목 *</label>
                            <input type="text" id="cd-editor-title" placeholder="메모 제목을 입력하세요">
                        </div>
                        <div class="cd-field">
                            <label>내용 *</label>
                            <textarea id="cd-editor-content" placeholder="메모 내용을 입력하세요. 예시) OOC: ..."></textarea>
                        </div>
                        <div style="display:flex; gap:8px;">
                            <button class="cd-btn cd-btn-close" style="padding:7px;" id="cd-editor-cancel">취소</button>
                            <button class="cd-btn cd-btn-save" style="padding:7px;" id="cd-editor-submit">메모 생성</button>
                        </div>
                    </div>

                    <!-- 메모 검색 -->
                    <div class="cd-field" style="margin-top:14px;">
                        <input type="text" id="cd-memo-search" placeholder="🔍 저장된 메모 제목/내용 검색...">
                    </div>

                    <!-- 저장된 메모 리스트 렌더링 컨테이너 -->
                    <div id="cd-memos-container"></div>
                </div>

                <!-- 3. 채팅방 탭 -->
                <div id="cd-tab-chatroom" class="cd-tab-content">
                    <div class="cd-panel-header">채팅방 도구 및 유틸리티</div>

                    <div class="cd-row">
                        <input type="checkbox" id="cd-showCharInfoPanel" ${config.showCharInfoPanel !== false ? 'checked' : ''}>
                        <label for="cd-showCharInfoPanel">채팅방에서 캐릭터 정보 사이드 패널 사용하기</label>
                    </div>

                    <div style="font-size:13px; color:#aaa; line-height:1.65;">
                        <p><b>📖 캐릭터 정보 사이드 패널이란?</b></p>
                        <p>채팅방 화면 오른쪽 가장자리에 작은 탭이 하나 생깁니다. 클릭하면 현재 대화 중인 캐릭터의 <b>세계관 / 크리에이터 코멘트</b> 등 소개란 내용을 패널로 펼쳐서 옆에서 바로 볼 수 있어요.</p>
                        <p>패널 좌측 가장자리를 마우스로 잡고 드래그하면 <b>패널 너비를 자유롭게 조절</b>할 수 있습니다.</p>
                        <p style="color:#888;">※ 캐릭터 정보는 채팅 화면 자체에는 없어서, 캐릭터의 프로필 페이지에서 자동으로 가져옵니다. 자동으로 찾지 못하면 아래에서 캐릭터 페이지 링크를 한 번 직접 입력해달라고 안내가 뜹니다 (해당 채팅방에 한해 기억해둡니다).</p>
                    </div>

                    <button type="button" class="cd-btn cd-btn-save" id="cd-charinfo-preview-btn" style="width:100%; margin-top:12px;">📖 지금 캐릭터 정보 미리보기 (이 창 안에서 바로 확인)</button>
                    <div class="cd-field" style="margin-top:10px;">
                        <label style="font-size:12px;">자동 탐지가 실패하면 캐릭터 페이지 주소를 직접 넣어주세요</label>
                        <input type="text" id="cd-charinfo-url-input" placeholder="https://caveduck.io/ko/characters/... 또는 UUID만">
                    </div>
                    <button type="button" class="cd-btn cd-btn-close" id="cd-charinfo-url-btn" style="width:100%; padding:8px; font-size:12.5px;">이 주소로 불러오기</button>
                    <div id="cd-charinfo-preview-body" style="margin-top:12px; font-size:12.5px;"></div>

                    <div class="cd-section-title" style="margin-top:22px;">출석 도우미</div>
                    <div style="font-size:12px; color:#999; line-height:1.6;">
                        출석은 케이브덕이 어떤 요청을 보내는지 알아야 자동화할 수 있습니다. <b>딱 한 번만</b> 케이브덕 화면에서 직접 출석을 누르시면, 스크립트가 그 요청을 학습해 다음부터는 아래 버튼(또는 자동)으로 처리합니다.
                    </div>
                    <div id="cd-attend-status" style="font-size:11.5px; color:#888; margin-top:8px;"></div>
                    <div style="display:flex; gap:8px; margin-top:8px;">
                        <button type="button" class="cd-btn cd-btn-save" id="cd-attend-run-btn" style="padding:8px; font-size:12px;">✅ 지금 출석하기</button>
                        <button type="button" class="cd-btn cd-btn-close" id="cd-attend-find-btn" style="padding:8px; font-size:12px;">화면에서 출석 버튼 찾기</button>
                    </div>
                    <div class="cd-row" style="margin-top:10px;">
                        <input type="checkbox" id="cd-autoAttendance" ${config.autoAttendance ? 'checked' : ''}>
                        <label for="cd-autoAttendance" style="font-size:12px;">학습된 출석 요청을 하루 1회 자동 실행</label>
                    </div>
                </div>

                <!-- 4. 서버상태 탭 -->
                <div id="cd-tab-myinfo" class="cd-tab-content">
                    <div class="cd-panel-header">응답 체감 지표</div>
                    <div style="font-size:12px; color:#888; line-height:1.6; margin-bottom:12px;">
                        <b>지금 모델 상태가 좋은지</b>를 남의 상태페이지가 아니라 <b>내 채팅 응답을 직접 재서</b> 보여줍니다.
                        첫 글자까지 걸린 시간(TTFB)과 초당 생성량을 매 응답마다 기록해 그래프로 누적합니다.
                    </div>

                    <div class="cd-metric-box" id="cd-metric-box">
                        <div class="cd-metric-score-row">
                            <span class="cd-metric-score cd-metric-grade-mid" id="cd-metric-score">--</span>
                            <span class="cd-metric-score-label">/ 100 체감 점수</span>
                        </div>
                        <div style="font-size:12px; color:#999;" id="cd-metric-summary">아직 측정된 응답이 없습니다.</div>
                        <div class="cd-chart" id="cd-metric-chart"></div>
                        <div class="cd-chart-axis"><span>오래된 응답</span><span>최근</span></div>
                        <table class="cd-metric-table" id="cd-metric-table"></table>
                        <div class="cd-metric-note">
                            점수는 <b>내 과거 기록과 비교한 상대 점수</b>입니다. 케이브덕이 어떤 모델을 쓰는지는 외부에서 알 수 없고,
                            모델 제공사도 "지금 품질 점수" 같은 수치를 공개하지 않기 때문에, 실제로 신뢰할 수 있는 방법은 이렇게 직접 재는 것뿐입니다.
                        </div>
                    </div>

                    <button type="button" class="cd-btn cd-btn-close" id="cd-metric-reset-btn" style="width:100%; padding:8px; font-size:12px;">측정 기록 초기화</button>
                    <div class="cd-row" style="margin-top:10px;">
                        <input type="checkbox" id="cd-metricsEnabled" ${config.metricsEnabled !== false ? 'checked' : ''}>
                        <label for="cd-metricsEnabled" style="font-size:12px;">응답 속도 측정 사용</label>
                    </div>

                    <div class="cd-section-title" style="margin-top:20px;">제공사 장애 공지</div>
                    <div class="cd-status-card" id="cd-status-claude">
                        <div class="cd-status-card-top">
                            <span class="cd-status-dot cd-status-dot-loading"></span>
                            <span class="cd-status-name">Claude (Anthropic)</span>
                        </div>
                        <div class="cd-status-desc">확인 중...</div>
                    </div>

                    <div class="cd-status-card" id="cd-status-gemini">
                        <div class="cd-status-card-top">
                            <span class="cd-status-dot cd-status-dot-loading"></span>
                            <span class="cd-status-name">Gemini (Google Cloud AI)</span>
                        </div>
                        <div class="cd-status-desc">확인 중...</div>
                    </div>

                    <button type="button" class="cd-btn cd-btn-save" id="cd-status-refresh-btn" style="width:100%; margin-top:10px;">🔄 지금 다시 확인하기</button>
                    <div style="font-size:11px; color:#666; margin-top:10px; line-height:1.5;">
                        출처: status.claude.com 공식 Statuspage API · status.cloud.google.com 장애 피드(Vertex AI / Generative AI 항목만 필터)
                    </div>
                </div>

                <!-- 5. 진단 탭 -->
                <div id="cd-tab-diag" class="cd-tab-content">
                    <div class="cd-panel-header">진단 / API 관찰 로그</div>
                    <div style="font-size:12px; color:#888; line-height:1.6; margin-bottom:12px;">
                        이 스크립트가 케이브덕 페이지에서 실제로 관찰한 요청 목록입니다.
                        캐릭터 정보나 차단목록이 안 불러와질 때, 여기 나오는 주소를 알려주시면 정확한 엔드포인트로 고정할 수 있습니다.
                    </div>
                    <div style="display:flex; gap:8px; margin-bottom:10px;">
                        <button type="button" class="cd-btn cd-btn-save" id="cd-diag-refresh-btn" style="padding:8px; font-size:12px;">🔄 로그 새로고침</button>
                        <button type="button" class="cd-btn cd-btn-close" id="cd-diag-copy-btn" style="padding:8px; font-size:12px;">📋 로그 복사</button>
                    </div>
                    <div id="cd-diag-summary" style="font-size:11.5px; color:#999; line-height:1.7; margin-bottom:10px;"></div>
                    <div id="cd-diag-log" style="border:1px solid #26262f; border-radius:8px; background:#101015; max-height:420px; overflow-y:auto;"></div>
                </div>

                <!-- 고정 하단 액션바 -->
                <div id="cd-panel-actions">
                    <button class="cd-btn cd-btn-close" id="cd-btn-close">닫기</button>
                    <button class="cd-btn cd-btn-save" id="cd-btn-save">설정 저장</button>
                </div>
            </div>
        `;
        document.body.appendChild(panelContainer);

        // 오버레이 및 패널 가시성 제어
        function toggle(show) {
            panelContainer.style.display = show ? 'block' : 'none';
            overlay.style.display = show ? 'block' : 'none';
            if (show) {
                renderMemos();
                applyAll();
            }
        }

        btn.addEventListener('click', () => toggle(true));
        overlay.addEventListener('click', () => toggle(false));
        panelContainer.querySelector('#cd-btn-close').addEventListener('click', () => toggle(false));

        const tabButtons = panelContainer.querySelectorAll('.cd-tab-btn');
        const tabContents = panelContainer.querySelectorAll('.cd-tab-content');

        tabButtons.forEach(button => {
            button.addEventListener('click', () => {
                const targetTab = button.getAttribute('data-tab');
                
                tabButtons.forEach(btn => btn.classList.remove('active'));
                tabContents.forEach(content => content.classList.remove('active'));
                
                button.classList.add('active');
                document.getElementById(`cd-tab-${targetTab}`).classList.add('active');

                // 탭을 열 때 그 탭이 보여줄 내용을 그 시점에 갱신
                if (targetTab === 'myinfo') {
                    renderMetrics();
                    refreshServerStatus();
                } else if (targetTab === 'diag') {
                    renderDiagLog();
                } else if (targetTab === 'chatroom') {
                    renderAttendanceStatus();
                } else if (targetTab === 'main') {
                    renderHarvestBox();
                }
            });
        });

        // 케이브덕 자체 모달(숨김/차단 관리 등)은 "바깥 클릭"을 감지하면 스스로 닫힌다.
        // 우리 패널은 body 직속 자식이라, 패널을 클릭하는 순간 그 이벤트가 document까지
        // 올라가서 케이브덕 모달의 외부클릭 핸들러를 깨우고 → 모달이 닫혀버렸다.
        // (사용자가 "차단 창 열어두고 누르면 그냥 닫힘"이라고 한 현상의 직접 원인)
        // 우리 패널 내부에서 발생한 포인터 이벤트는 document로 전파되지 않게 차단한다.
        ['mousedown', 'pointerdown', 'touchstart', 'click'].forEach(type => {
            panelContainer.addEventListener(type, (e) => { e.stopPropagation(); });
        });

        // 반투명 슬라이더 제어
        const slider = document.getElementById('cd-blockedOpacity');
        const opacityText = document.getElementById('cd-opacity-val-text');
        
        slider.addEventListener('input', (e) => {
            const val = e.target.value;
            opacityText.innerText = `${val}%`;
            config.blockedOpacity = parseInt(val);
            document.documentElement.style.setProperty('--cd-blocked-opacity', (val / 100).toString());
            applyAll();
        });

        // 매니저 전체 창 투명도 슬라이더 제어
        const panelSlider = document.getElementById('cd-panelOpacity');
        const panelOpacityText = document.getElementById('cd-panel-opacity-text');

        panelSlider.addEventListener('input', (e) => {
            const val = e.target.value;
            panelOpacityText.innerText = `${val}%`;
            config.panelOpacity = parseInt(val);
            document.documentElement.style.setProperty('--cd-panel-opacity-val', (val / 100).toString());
        });

        function readDraft() {
            return {
                hideBanner: panelContainer.querySelector('#cd-hideBanner').checked,
                preferTags: config.preferTags,
                blockedTags: config.blockedTags,
                blockedCreators: config.blockedCreators,
                preferBroadMatch: config.preferBroadMatch,
                blockedBroadMatch: config.blockedBroadMatch,
                blockedOpacity: parseInt(slider.value),
                panelOpacity: parseInt(panelSlider.value),
                panelWidth: config.panelWidth,
                charInfoPanelWidth: config.charInfoPanelWidth,
                showCharInfoPanel: panelContainer.querySelector('#cd-showCharInfoPanel').checked
            };
        }

        panelContainer.querySelector('#cd-btn-save').addEventListener('click', () => {
            saveConfig(readDraft());
            toggle(false);
        });

        // 실시간 입력 연동
        panelContainer.querySelector('#cd-hideBanner').addEventListener('change', () => {
            config.hideBanner = panelContainer.querySelector('#cd-hideBanner').checked;
            applyAll();
        });

        // 태그/제작자 칩 입력 UI 공용 초기화 함수.
        // config[configKey]는 콤마 구분 문자열로 그대로 저장하되, 화면에는 칩+입력창으로 표시.
        function setupChipInput(boxId, inputId, configKey, chipExtraClass) {
            const box = panelContainer.querySelector(`#${boxId}`);
            const input = panelContainer.querySelector(`#${inputId}`);

            function getList() {
                return config[configKey].split(',').map(s => s.trim()).filter(Boolean);
            }

            function setList(list) {
                config[configKey] = list.join(', ');
                renderChips();
                applyAll();
            }

            function renderChips() {
                box.querySelectorAll('.cd-chip').forEach(chip => chip.remove());
                const list = getList();
                list.forEach((term, idx) => {
                    const chip = document.createElement('span');
                    chip.className = 'cd-chip' + (chipExtraClass ? ' ' + chipExtraClass : '');
                    chip.innerHTML = `<span class="cd-chip-text"></span><span class="cd-chip-remove">✕</span>`;
                    chip.querySelector('.cd-chip-text').textContent = term;
                    chip.querySelector('.cd-chip-remove').addEventListener('click', () => {
                        const updated = getList().filter((_, i) => i !== idx);
                        setList(updated);
                    });
                    box.insertBefore(chip, input);
                });
            }

            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const val = input.value.trim();
                    if (val) {
                        const updated = getList();
                        if (!updated.includes(val)) {
                            updated.push(val);
                            setList(updated);
                        }
                        input.value = '';
                    }
                } else if (e.key === 'Backspace' && input.value === '') {
                    // 입력창이 비어있을 때 Backspace를 누르면 마지막 칩 제거
                    const updated = getList();
                    if (updated.length > 0) {
                        updated.pop();
                        setList(updated);
                    }
                }
            });

            // 입력창 어디를 클릭해도 텍스트 인풋에 포커스가 가도록
            box.addEventListener('click', (e) => {
                if (e.target === box) input.focus();
            });

            chipRenderers[configKey] = renderChips;
            renderChips();
        }

        setupChipInput('cd-preferTags-box', 'cd-preferTags-input', 'preferTags');
        setupChipInput('cd-blockedTags-box', 'cd-blockedTags-input', 'blockedTags', 'cd-chip-block');
        setupChipInput('cd-blockedCreators-box', 'cd-blockedCreators-input', 'blockedCreators', 'cd-chip-block');

        panelContainer.querySelector('#cd-preferBroadMatch').addEventListener('change', (e) => {
            config.preferBroadMatch = e.target.checked;
            applyAll();
        });
        panelContainer.querySelector('#cd-blockedBroadMatch').addEventListener('change', (e) => {
            config.blockedBroadMatch = e.target.checked;
            applyAll();
        });
        panelContainer.querySelector('#cd-showCharInfoPanel').addEventListener('change', (e) => {
            config.showCharInfoPanel = e.target.checked;
            GM_setValue(CONFIG_KEY, config);
            const tab = document.getElementById('cd-charinfo-tab-handle');
            if (tab) tab.style.display = config.showCharInfoPanel ? '' : 'none';
            if (!config.showCharInfoPanel) {
                const panel = document.getElementById('cd-charinfo-panel');
                if (panel) panel.classList.remove('cd-charinfo-open');
            }
        });
        panelContainer.querySelector('#cd-syncCaveduckHidden').addEventListener('change', (e) => {
            config.syncCaveduckHidden = e.target.checked;
            GM_setValue(CONFIG_KEY, config);
        });
        panelContainer.querySelector('#cd-autoPaginateSync').addEventListener('change', (e) => {
            config.autoPaginateSync = e.target.checked;
            GM_setValue(CONFIG_KEY, config);
        });
        panelContainer.querySelector('#cd-harvest-apply-btn').addEventListener('click', () => {
            applyHarvestedToBlockList(true);
        });
        panelContainer.querySelector('#cd-harvest-clear-btn').addEventListener('click', () => {
            harvestedHandles = [];
            GM_setValue(HIDDEN_KEY, harvestedHandles);
            renderHarvestBox();
        });
        panelContainer.querySelector('#cd-harvest-api-btn').addEventListener('click', () => {
            fetchHiddenListViaApi();
        });
        panelContainer.querySelector('#cd-metricsEnabled').addEventListener('change', (e) => {
            config.metricsEnabled = e.target.checked;
            GM_setValue(CONFIG_KEY, config);
        });
        panelContainer.querySelector('#cd-metric-reset-btn').addEventListener('click', () => {
            metrics = [];
            GM_setValue(METRICS_KEY, metrics);
            renderMetrics();
        });
        panelContainer.querySelector('#cd-autoAttendance').addEventListener('change', (e) => {
            config.autoAttendance = e.target.checked;
            GM_setValue(CONFIG_KEY, config);
            renderAttendanceStatus();
        });
        panelContainer.querySelector('#cd-attend-run-btn').addEventListener('click', () => {
            runAttendance(true);
        });
        panelContainer.querySelector('#cd-attend-find-btn').addEventListener('click', () => {
            findAndClickAttendanceButton();
        });
        panelContainer.querySelector('#cd-diag-refresh-btn').addEventListener('click', () => {
            renderDiagLog();
        });
        panelContainer.querySelector('#cd-diag-copy-btn').addEventListener('click', () => {
            fallbackCopy(buildDiagReport(), '진단 로그를 클립보드에 복사했습니다!');
        });
        panelContainer.querySelector('#cd-charinfo-url-btn').addEventListener('click', () => {
            const raw = panelContainer.querySelector('#cd-charinfo-url-input').value.trim();
            if (!raw) {
                showFeedbackMessage('캐릭터 페이지 주소를 먼저 입력해주세요.');
                return;
            }
            const previewBody = document.getElementById('cd-charinfo-preview-body');
            loadCharInfo(previewBody, normalizeCharacterUrl(raw));
        });

        const memoForm = document.getElementById('cd-memo-editor');
        const showFormBtn = document.getElementById('cd-memo-show-creator');
        const cancelFormBtn = document.getElementById('cd-editor-cancel');
        const submitFormBtn = document.getElementById('cd-editor-submit');
        const memoSearchInput = document.getElementById('cd-memo-search');

        memoSearchInput.addEventListener('input', (e) => {
            memoSearchQuery = e.target.value;
            renderMemos();
        });

        showFormBtn.addEventListener('click', () => {
            editingMemoId = null;
            submitFormBtn.textContent = '메모 생성';
            document.getElementById('cd-editor-title').value = '';
            document.getElementById('cd-editor-content').value = '';
            memoForm.style.display = 'flex';
        });

        cancelFormBtn.addEventListener('click', () => {
            memoForm.style.display = 'none';
            editingMemoId = null;
            submitFormBtn.textContent = '메모 생성';
            document.getElementById('cd-editor-title').value = '';
            document.getElementById('cd-editor-content').value = '';
        });

        submitFormBtn.addEventListener('click', () => {
            const titleVal = document.getElementById('cd-editor-title').value.trim();
            const contentVal = document.getElementById('cd-editor-content').value.trim();

            if (!titleVal || !contentVal) {
                return;
            }

            const now = new Date();
            const dateStr = `${now.getFullYear()}년 ${now.getMonth() + 1}월 ${now.getDate()}일 ${now.getHours() >= 12 ? '오후' : '오전'} ${now.getHours() % 12 || 12}:${String(now.getMinutes()).padStart(2, '0')}`;

            if (editingMemoId) {
                // 불러오기로 편집 중이던 기존 메모를 갱신
                const target = memos.find(m => m.id === editingMemoId);
                if (target) {
                    target.title = titleVal;
                    target.content = contentVal;
                    target.date = dateStr + ' (수정됨)';
                }
                showFeedbackMessage('메모가 수정되었습니다!');
            } else {
                const newMemo = {
                    id: 'memo-' + Date.now(),
                    title: titleVal,
                    content: contentVal,
                    date: dateStr
                };
                memos.unshift(newMemo);
            }

            saveMemos();
            renderMemos();

            // 입력 필드 초기화
            editingMemoId = null;
            submitFormBtn.textContent = '메모 생성';
            memoForm.style.display = 'none';
            document.getElementById('cd-editor-title').value = '';
            document.getElementById('cd-editor-content').value = '';
        });

        // 메모 초기화
        document.getElementById('cd-memo-clear-all').addEventListener('click', () => {
            memos = [];
            saveMemos();
            renderMemos();
        });

        // 초기 Opacity CSS 변수 매핑
        document.documentElement.style.setProperty('--cd-blocked-opacity', (config.blockedOpacity / 100).toString());
        document.documentElement.style.setProperty('--cd-panel-opacity-val', (config.panelOpacity / 100).toString());
        document.documentElement.style.setProperty('--cd-panel-width', (config.panelWidth || 440) + 'px');

        // 매니저 창 너비 드래그 리사이즈 (좌측 가장자리를 잡고 늘리거나 줄임)
        const panelResizeHandle = panelContainer.querySelector('#cd-panel-resize-handle');
        let panelResizing = false;
        panelResizeHandle.addEventListener('mousedown', (e) => {
            panelResizing = true;
            e.preventDefault();
            document.body.style.userSelect = 'none';
        });
        document.addEventListener('mousemove', (e) => {
            if (!panelResizing) return;
            const newWidth = Math.min(window.innerWidth * 0.95, Math.max(360, window.innerWidth - e.clientX));
            document.documentElement.style.setProperty('--cd-panel-width', newWidth + 'px');
        });
        document.addEventListener('mouseup', () => {
            if (!panelResizing) return;
            panelResizing = false;
            document.body.style.userSelect = '';
            const widthPx = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--cd-panel-width'));
            config.panelWidth = widthPx;
            GM_setValue(CONFIG_KEY, config);
        });

        // 서버 알리미 새로고침 버튼
        panelContainer.querySelector('#cd-status-refresh-btn').addEventListener('click', () => {
            refreshServerStatus();
        });

        // 캐릭터 정보 미리보기 버튼 - 매니저 창 안에서 직접 결과를 렌더링 (플로팅 패널이 안 보일 때의 대체 경로)
        panelContainer.querySelector('#cd-charinfo-preview-btn').addEventListener('click', () => {
            const previewBody = document.getElementById('cd-charinfo-preview-body');
            loadCharInfo(previewBody);
        });

        // 최초 렌더
        renderHarvestBox();
        renderMetrics();
        renderAttendanceStatus();
    }

    function renderMemos() {
        const container = document.getElementById('cd-memos-container');
        if (!container) return;

        const query = memoSearchQuery.trim().toLowerCase();
        const filteredMemos = query
            ? memos.filter(m => m.title.toLowerCase().includes(query) || m.content.toLowerCase().includes(query))
            : memos;

        if (memos.length === 0) {
            container.innerHTML = `<div style="text-align:center; padding:30px; color:#666;">저장된 메모가 없습니다.<br>새로운 문구를 등록해 보세요!</div>`;
            return;
        }

        if (filteredMemos.length === 0) {
            container.innerHTML = `<div style="text-align:center; padding:30px; color:#666;">"${escapeHtml(memoSearchQuery)}"와 일치하는 메모가 없습니다.</div>`;
            return;
        }

        container.innerHTML = '';
        filteredMemos.forEach(memo => {
            const card = document.createElement('div');
            card.className = 'cd-memo-card';
            card.innerHTML = `
                <div class="cd-memo-card-top">
                    <div>
                        <div class="cd-memo-title">${escapeHtml(memo.title)}</div>
                        <div class="cd-memo-date">${memo.date}</div>
                    </div>
                    <div class="cd-memo-actions-trigger" data-id="${memo.id}">🗑️</div>
                </div>
                <div class="cd-memo-body">${escapeHtml(memo.content)}</div>
                <div class="cd-memo-btn-row">
                    <button class="cd-memo-action-btn inject-chat" data-id="${memo.id}">
                        <svg viewBox="0 0 24 24" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                        입력창
                    </button>
                    <button class="cd-memo-action-btn load-editor" data-id="${memo.id}">
                        <svg viewBox="0 0 24 24" stroke-width="2"><path d="M21 12a9 9 0 1 1-3-6.7"></path><path d="M21 3v6h-6"></path></svg>
                        불러오기
                    </button>
                    <button class="cd-memo-action-btn copy-raw" data-id="${memo.id}">
                        <svg viewBox="0 0 24 24" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2 2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                        복사
                    </button>
                </div>
            `;
            container.appendChild(card);
        });

        // 메모 제거 연결
        container.querySelectorAll('.cd-memo-actions-trigger').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const id = btn.getAttribute('data-id');
                memos = memos.filter(m => m.id !== id);
                if (editingMemoId === id) editingMemoId = null;
                saveMemos();
                renderMemos();
            });
        });

        // 입력창 주입 액션
        container.querySelectorAll('.inject-chat').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-id');
                const memo = memos.find(m => m.id === id);
                if (memo) {
                    const chatInput = document.querySelector('textarea[name="userInput"]');
                    if (chatInput) {
                        injectTextIntoReactInput(chatInput, memo.content);
                        showFeedbackMessage('채팅창 입력칸에 문구를 주입했습니다!');
                    } else {
                        fallbackCopy(memo.content, '채팅방 입력창을 찾지 못해 클립보드에 복사했습니다!');
                    }
                }
            });
        });

        // 불러오기 액션 - 기존 메모 내용을 편집 폼에 채워서 수정/재사용 가능하게 함
        container.querySelectorAll('.load-editor').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-id');
                const memo = memos.find(m => m.id === id);
                if (!memo) return;

                editingMemoId = memo.id;
                const memoForm = document.getElementById('cd-memo-editor');
                const titleInput = document.getElementById('cd-editor-title');
                const contentInput = document.getElementById('cd-editor-content');
                const submitBtn = document.getElementById('cd-editor-submit');

                titleInput.value = memo.title;
                contentInput.value = memo.content;
                submitBtn.textContent = '수정 내용 저장';
                memoForm.style.display = 'flex';
                memoForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
                titleInput.focus();
            });
        });

        // 복사 액션
        container.querySelectorAll('.copy-raw').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-id');
                const memo = memos.find(m => m.id === id);
                if (memo) {
                    fallbackCopy(memo.content, '클립보드에 복사되었습니다!');
                }
            });
        });
    }

    // React로 제어되는 textarea/input은 value를 직접 대입해도 내부 상태가 갱신되지 않고
    // 다시 빈 값으로 되돌아간다. React는 자체 value setter를 오버라이드해두기 때문에,
    // 네이티브 prototype의 setter를 직접 호출해 우회한 뒤 InputEvent를 발생시켜야 React가 이를 감지한다.
    function injectTextIntoReactInput(el, text) {
        const isTextarea = el.tagName === 'TEXTAREA';
        const proto = isTextarea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;

        el.focus();
        nativeSetter.call(el, text);

        // React 16+는 'input' 이벤트를 리스닝하므로 InputEvent로 발생시켜야 합성 이벤트 핸들러가 반응함
        const inputEvent = new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text });
        el.dispatchEvent(inputEvent);

        // 일부 폼은 change 이벤트도 함께 보고 있어 안전하게 같이 발생
        el.dispatchEvent(new Event('change', { bubbles: true }));

        // 커서를 맨 끝으로 이동
        try {
            el.setSelectionRange(text.length, text.length);
        } catch (e) {
            // selection 미지원 입력 타입일 경우 무시
        }
    }

    // fallback 복사기 (Sandboxed Iframe 환경 안전성 최적화)
    function fallbackCopy(text, successMsg) {
        const el = document.createElement('textarea');
        el.value = text;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        try {
            document.execCommand('copy');
            showFeedbackMessage(successMsg);
        } catch (err) {
            console.error('클립보드 복사 실패', err);
        }
        document.body.removeChild(el);
    }

    function showFeedbackMessage(msg) {
        const exist = document.getElementById('cd-feedback-toast');
        if (exist) exist.remove();

        const toast = document.createElement('div');
        toast.id = 'cd-feedback-toast';
        toast.style.cssText = `
            position: fixed; bottom: 30px; left: 50%; transform: translateX(-50%);
            background: #FFD700; color: #111; padding: 12px 24px; border-radius: 20px;
            font-size: 13px; font-weight: bold; z-index: 10000000;
            box-shadow: 0 4px 15px rgba(0,0,0,0.5); pointer-events: none;
            transition: opacity 0.3s; opacity: 1;
        `;
        toast.innerText = msg;
        document.body.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
        }, 2200);
    }

    function escapeHtml(text) {
        return text
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    function updatePreview(stats) {
        const box = document.getElementById('cd-preview-box');
        if (!box) return;
        box.innerHTML = `
            현재 페이지 캐릭터 카드: <b>${stats.total}</b>개<br>
            태그 필터 반투명 블라인드: <b style="color:#4facfe">${stats.masked}</b>개<br>
            선호 태그 매칭: <b style="color:#FFD700">${stats.highlight}</b>개<br>
            제작자 차단으로 숨김: <b style="color:#ff4646">${stats.creatorBlocked || 0}</b>개
        `;
    }

    // ===================== 서버 알리미 =====================
    // Claude(Anthropic)는 공식 Statuspage.io JSON API를 사용해 정확한 지표를 가져오고,
    // Gemini(Google AI Studio)는 공식 JSON API가 없어 상태 페이지 HTML을 최선을 다해 스캔한다.

    // GM_xmlhttpRequest 래퍼. 페이지의 CORS/CSP 제약을 받지 않고,
    // 학습한 레시피(메서드/헤더/본문)를 그대로 재현할 수 있게 옵션을 받는다.
    function gmRequest(url, opts) {
        const o = opts || {};
        return new Promise((resolve, reject) => {
            const req = {
                method: o.method || 'GET',
                url: url,
                timeout: o.timeout || 15000,
                onload: (res) => resolve(res),
                onerror: (err) => reject(new Error('네트워크 오류')),
                ontimeout: () => reject(new Error('시간 초과'))
            };
            if (o.headers && Object.keys(o.headers).length) {
                // 브라우저가 직접 관리하는 헤더는 넘기면 거부되므로 제외
                const forbidden = /^(host|connection|content-length|origin|referer|user-agent|cookie|sec-|accept-encoding)/i;
                const safe = {};
                for (const k in o.headers) {
                    if (!forbidden.test(k)) safe[k] = o.headers[k];
                }
                req.headers = safe;
            }
            if (o.data != null) req.data = o.data;
            GM_xmlhttpRequest(req);
        });
    }

    async function refreshServerStatus() {
        refreshClaudeStatus();
        refreshGeminiStatus();
    }

    async function refreshClaudeStatus() {
        const card = document.getElementById('cd-status-claude');
        if (!card) return;
        const dot = card.querySelector('.cd-status-dot');
        const desc = card.querySelector('.cd-status-desc');

        setStatusLoading(dot, desc);

        try {
            const res = await gmRequest('https://status.claude.com/api/v2/status.json');
            const data = JSON.parse(res.responseText);
            const indicator = data.status.indicator; // none | minor | major | critical
            const description = data.status.description; // 예: "All Systems Operational"

            applyStatusIndicator(dot, desc, indicator, description);
        } catch (err) {
            setStatusError(dot, desc);
        }
    }

    async function refreshGeminiStatus() {
        const card = document.getElementById('cd-status-gemini');
        if (!card) return;
        const dot = card.querySelector('.cd-status-dot');
        const desc = card.querySelector('.cd-status-desc');

        setStatusLoading(dot, desc);

        try {
            // 이전 버전은 aistudio.google.com/status 의 HTML을 긁었는데, 그 주소는 로그인 기반
            // SPA라서 실제 상태 문구가 HTML에 없다 → 판정이 사실상 무의미했다.
            // Google Cloud 상태 페이지는 공개 JSON 장애 피드를 제공하므로 그것을 쓴다.
            const res = await gmRequest('https://status.cloud.google.com/incidents.json');
            const all = JSON.parse(res.responseText);

            // Gemini/Vertex AI 관련 항목만, 그리고 아직 끝나지 않은 장애만 추린다.
            const aiRe = /(vertex ai|generative ai|gemini|ai platform)/i;
            const open = all.filter(inc => {
                const name = (inc.service_name || '') + ' ' + (inc.external_desc || '');
                if (!aiRe.test(name)) return false;
                return !inc.end; // end가 없으면 진행 중
            });

            if (open.length === 0) {
                applyStatusIndicator(dot, desc, 'none', 'Vertex AI / Gemini 계열에 진행 중인 공개 장애가 없습니다');
            } else {
                const worst = open.some(i => /high|critical/i.test(i.severity || '')) ? 'major' : 'minor';
                const first = open[0];
                applyStatusIndicator(dot, desc, worst, `${open.length}건 진행 중: ${(first.external_desc || '').slice(0, 80)}`);
            }
        } catch (err) {
            setStatusError(dot, desc);
        }
    }

    function setStatusLoading(dotEl, descEl) {
        dotEl.className = 'cd-status-dot cd-status-dot-loading';
        descEl.textContent = '확인 중...';
    }

    function setStatusError(dotEl, descEl) {
        dotEl.className = 'cd-status-dot cd-status-dot-unknown';
        descEl.textContent = '상태를 불러오지 못했습니다. 새로고침 버튼으로 다시 시도해주세요.';
    }

    function applyStatusIndicator(dotEl, descEl, indicator, description) {
        const colorClass = {
            none: 'cd-status-dot-ok',
            minor: 'cd-status-dot-minor',
            major: 'cd-status-dot-major',
            critical: 'cd-status-dot-major',
            unknown: 'cd-status-dot-unknown'
        }[indicator] || 'cd-status-dot-unknown';

        dotEl.className = 'cd-status-dot ' + colorClass;
        descEl.textContent = description;
    }

    function injectChatroomUtility() {
        injectCharInfoPanelHandle();
    }

    // ===================== 캐릭터 정보 사이드 패널 =====================
    // 채팅방(/ko/talk/{uuid}) 화면 우측에 작은 탭 손잡이를 붙이고,
    // 클릭하면 캐릭터 프로필 페이지에서 세계관/코멘트 등 markdown-body 콘텐츠를 가져와 보여준다.

    function injectCharInfoPanelHandle() {
        if (config.showCharInfoPanel === false) return;

        // 채팅방 여부 판단: /talk/ 경로 + 입력창 존재
        const chatInput = document.querySelector('textarea[name="userInput"]');
        const isTalkPage = /\/talk\//.test(location.pathname);
        if (!chatInput || !isTalkPage) {
            const existingHandle = document.getElementById('cd-charinfo-tab-handle');
            const existingPanel = document.getElementById('cd-charinfo-panel');
            if (existingHandle) existingHandle.remove();
            if (existingPanel) existingPanel.remove();
            return;
        }

        if (document.getElementById('cd-charinfo-tab-handle')) return; // 이미 주입됨

        // 탭 손잡이 (화면 우측 가장자리에 세로로 붙는 버튼)
        const handle = document.createElement('button');
        handle.id = 'cd-charinfo-tab-handle';
        handle.type = 'button';
        handle.title = '캐릭터 정보 보기';
        handle.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg><span>캐릭터 정보</span>`;

        // 패널 본체
        const panel = document.createElement('div');
        panel.id = 'cd-charinfo-panel';
        panel.style.width = (config.charInfoPanelWidth || 380) + 'px';
        panel.innerHTML = `
            <div class="cd-charinfo-resize-handle" id="cd-charinfo-resize"></div>
            <div class="cd-charinfo-header">
                <span>📖 캐릭터 정보</span>
                <button type="button" id="cd-charinfo-close">✕</button>
            </div>
            <div class="cd-charinfo-body" id="cd-charinfo-body">
                <div class="cd-charinfo-loading">불러오는 중...</div>
            </div>
        `;

        handle.addEventListener('click', () => {
            const opening = !panel.classList.contains('cd-charinfo-open');
            panel.classList.toggle('cd-charinfo-open');
            if (opening) loadCharInfo();
        });

        // 이 패널의 클릭도 케이브덕 모달을 닫지 않도록 전파를 끊는다
        ['mousedown', 'pointerdown', 'touchstart', 'click'].forEach(type => {
            panel.addEventListener(type, (e) => { e.stopPropagation(); });
        });

        panel.querySelector('#cd-charinfo-close').addEventListener('click', () => {
            panel.classList.remove('cd-charinfo-open');
        });

        // 패널 너비 드래그 리사이즈
        const resizeHandle = panel.querySelector('#cd-charinfo-resize');
        let resizing = false;
        resizeHandle.addEventListener('mousedown', (e) => {
            resizing = true;
            e.preventDefault();
            document.body.style.userSelect = 'none';
        });
        document.addEventListener('mousemove', (e) => {
            if (!resizing) return;
            const newWidth = Math.min(720, Math.max(280, window.innerWidth - e.clientX));
            panel.style.width = newWidth + 'px';
        });
        document.addEventListener('mouseup', () => {
            if (!resizing) return;
            resizing = false;
            document.body.style.userSelect = '';
            config.charInfoPanelWidth = parseInt(panel.style.width);
            GM_setValue(CONFIG_KEY, config);
        });

        document.body.appendChild(handle);
        document.body.appendChild(panel);
    }

    // ===================== 캐릭터 정보 로더 (다중 전략) =====================
    // 이전 버전이 실패한 이유:
    //   케이브덕은 클라이언트 렌더링(SPA)이라, 캐릭터 페이지 주소로 HTML만 받아오면
    //   본문이 비어 있는 껍데기가 온다. 그래서 .markdown-body 를 찾아도 0개가 나오고
    //   "정보를 찾지 못했습니다"로 끝났다. 주소를 직접 넣어도 같은 이유로 실패한다.
    // 그래서 아래 순서로 시도한다. 각 단계 결과는 화면에 그대로 보여준다.
    //   1) 스니퍼 캐시 - 페이지가 이미 받아온 캐릭터 JSON을 재사용 (네트워크 0회, 가장 정확)
    //   2) 동일 출처 iframe - 실제로 렌더될 때까지 기다렸다가 DOM에서 추출 (SPA 대응)
    //   3) GM_xmlhttpRequest HTML - 서버 렌더 흔적 / Next.js 데이터 페이로드에서 추출
    //   4) 수동 주소 입력

    const STEP_OK = 'ok', STEP_FAIL = 'fail', STEP_SKIP = 'skip';

    function normalizeCharacterUrl(raw) {
        if (!raw) return null;
        const val = String(raw).trim();
        if (/^https?:\/\//i.test(val)) return val;
        if (val.startsWith('/')) return location.origin + val;
        // UUID나 ID만 넣은 경우
        if (/^[a-z0-9-]{8,}$/i.test(val)) return `${location.origin}/ko/characters/${val}`;
        return val;
    }

    // 캐릭터 ID를 여러 경로로 추정한다.
    function guessCharacterUrl() {
        // (1) 지금 보고 있는 페이지 자체가 캐릭터 페이지인 경우
        const selfMatch = location.pathname.match(/\/characters?\/([a-z0-9-]{8,})/i);
        if (selfMatch) return location.origin + location.pathname;

        // (2) 화면 안에 캐릭터 페이지로 가는 링크가 있는 경우 (채팅방 헤더 등)
        const link = document.querySelector('a[href*="/character/"], a[href*="/characters/"]');
        if (link) {
            const href = link.getAttribute('href');
            if (href) return normalizeCharacterUrl(href);
        }

        // (3) 스니퍼가 관찰한 응답 JSON 안의 character id
        const fromCache = findCharacterIdInJsonCache();
        if (fromCache) return `${location.origin}/ko/characters/${fromCache}`;

        // (4) 페이지에 심어진 스크립트 데이터에서 정규식으로 추출
        const fromScript = findCharacterIdInScripts();
        if (fromScript) return `${location.origin}/ko/characters/${fromScript}`;

        // (5) 구버전 경로: __NEXT_DATA__ 재귀 탐색
        const fromNext = findCharacterIdFromNextData();
        if (fromNext) return `${location.origin}/ko/characters/${fromNext}`;

        return null;
    }

    function findCharacterIdInJsonCache() {
        const idRe = /^[a-z0-9][a-z0-9-]{7,}$/i;
        for (const entry of jsonCache) {
            let found = null;
            deepWalk(entry.json, (key, val) => {
                if (found) return;
                if (typeof val === 'string' && /^character[_-]?id$/i.test(key) && idRe.test(val)) found = val;
            });
            if (found) return found;
        }
        return null;
    }

    function findCharacterIdInScripts() {
        try {
            const scripts = Array.from(document.querySelectorAll('script'));
            for (const s of scripts) {
                const t = s.textContent;
                if (!t || t.length < 20) continue;
                const m = t.match(/character[_-]?id\\?["']?\s*[:=]\s*\\?["']([a-z0-9][a-z0-9-]{7,})\\?["']/i)
                    || t.match(/\/characters?\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
                if (m) return m[1];
            }
        } catch (e) { /* 무시 */ }
        return null;
    }

    // 객체 트리를 재귀적으로 훑으며 (키, 값) 쌍마다 콜백을 호출
    function deepWalk(obj, visit, depth) {
        const d = depth || 0;
        if (obj == null || d > 12) return;
        if (Array.isArray(obj)) {
            for (const item of obj) deepWalk(item, visit, d + 1);
            return;
        }
        if (typeof obj !== 'object') return;
        for (const k in obj) {
            const v = obj[k];
            visit(k, v, obj);
            if (v && typeof v === 'object') deepWalk(v, visit, d + 1);
        }
    }

    // 캐릭터 정보처럼 보이는 필드들에 사람이 읽을 이름을 붙인다.
    const CHAR_FIELD_LABELS = [
        [/^(name|character_name|char_name|title)$/i, '이름'],
        [/(world|setting|background|lore|scenario|universe)/i, '세계관'],
        [/(creator_?comment|comment|note)/i, '크리에이터 코멘트'],
        [/(persona|personality|character_?info|definition|prompt|system)/i, '캐릭터 설정'],
        [/(greeting|first_?mes|first_?message|opening|intro_?message)/i, '첫 메시지'],
        [/(example|sample|dialog)/i, '대화 예시'],
        [/(description|profile|summary|intro|detail)/i, '소개'],
        [/^(tags?|categor(y|ies)|keywords?)$/i, '태그']
    ];

    function labelForField(key) {
        for (const [re, label] of CHAR_FIELD_LABELS) {
            if (re.test(key)) return label;
        }
        return null;
    }

    // 탭 노출 순서는 API의 키 순서가 아니라 "사람이 읽는 순서"로 고정한다.
    // (API 응답 구조가 바뀌어도 탭 순서가 뒤죽박죽되지 않게)
    const CHAR_LABEL_ORDER = ['이름', '소개', '세계관', '캐릭터 설정', '첫 메시지', '대화 예시', '크리에이터 코멘트', '태그'];

    function labelRank(label) {
        const idx = CHAR_LABEL_ORDER.indexOf(label);
        return idx === -1 ? CHAR_LABEL_ORDER.length : idx;
    }

    // 스니퍼가 캐시한 JSON 응답들 중에서 "캐릭터 상세"처럼 보이는 객체를 찾아 섹션 목록으로 만든다.
    function findCharacterDataInCache() {
        let best = null;

        for (const entry of jsonCache) {
            if (!entry.tags.includes('character') && !entry.tags.includes('talk')) continue;

            deepWalk(entry.json, (key, val) => {
                if (!val || typeof val !== 'object' || Array.isArray(val)) return;

                let hasName = false;
                let longTextTotal = 0;
                let labeledCount = 0;

                for (const k in val) {
                    const v = val[k];
                    if (typeof v !== 'string') continue;
                    if (/^(name|character_name|char_name|title)$/i.test(k) && v.trim().length > 0) hasName = true;
                    if (v.length >= 40) {
                        longTextTotal += v.length;
                        if (labelForField(k)) labeledCount++;
                    }
                }

                if (hasName && longTextTotal >= 60) {
                    const score = longTextTotal + labeledCount * 500;
                    if (!best || score > best.score) best = { score, obj: val, url: entry.url };
                }
            });
        }

        if (!best) return null;
        return { sections: sectionsFromObject(best.obj), sourceUrl: best.url };
    }

    function sectionsFromObject(obj) {
        const sections = [];
        const seen = new Set();

        const push = (label, text) => {
            const clean = String(text).trim();
            if (!clean || seen.has(label + clean.slice(0, 30))) return;
            seen.add(label + clean.slice(0, 30));
            sections.push({
                label,
                html: `<div style="white-space:pre-wrap; line-height:1.75;">${escapeHtml(clean)}</div>`
            });
        };

        // 라벨이 붙는 필드를 우선 배치
        const labeled = [];
        const plain = [];
        for (const k in obj) {
            const v = obj[k];
            if (typeof v === 'string') {
                if (v.trim().length < 2) continue;
                (labelForField(k) ? labeled : plain).push([k, v]);
            } else if (Array.isArray(v) && v.length && v.every(x => typeof x === 'string')) {
                (labelForField(k) ? labeled : plain).push([k, v.join(', ')]);
            }
        }

        labeled
            .sort((a, b) => labelRank(labelForField(a[0])) - labelRank(labelForField(b[0])))
            .forEach(([k, v]) => push(labelForField(k), v));
        // 라벨이 없어도 충분히 긴 텍스트면 원래 키 이름으로 보여준다 (놓치는 정보 방지)
        plain.forEach(([k, v]) => { if (v.length >= 40) push(k, v); });

        return sections;
    }

    // 현재 talk / 캐릭터를 기준으로 정보를 찾아 body 안에 렌더링한다.
    // forcedUrl을 주면 그 주소만 사용한다.
    async function loadCharInfo(targetBody, forcedUrl) {
        const body = targetBody || document.getElementById('cd-charinfo-body');
        if (!body) return;

        const steps = [];
        body.innerHTML = `<div class="cd-charinfo-loading">캐릭터 정보를 찾는 중...</div>`;

        const talkMatch = location.pathname.match(/\/talk\/([a-z0-9-]{8,})/i);
        const talkId = talkMatch ? talkMatch[1] : null;
        const cacheKey = talkId ? `cd_char_url_${talkId}` : null;

        // --- 1단계: 스니퍼 캐시 ---
        if (!forcedUrl) {
            const sniffed = findCharacterDataInCache();
            if (sniffed && sniffed.sections.length) {
                steps.push([STEP_OK, `페이지가 이미 받아온 응답에서 캐릭터 데이터를 찾았습니다 (${sniffed.sections.length}개 항목)`]);
                renderCharInfoResult(body, sniffed.sections, steps, cacheKey);
                return;
            }
            steps.push([STEP_FAIL, `관찰된 응답(${jsonCache.length}건) 중에 캐릭터 상세 데이터가 없었습니다`]);
        } else {
            steps.push([STEP_SKIP, '수동 주소가 지정되어 캐시 단계를 건너뜁니다']);
        }

        // --- 주소 확정 ---
        let charUrl = forcedUrl
            || (cacheKey ? GM_getValue(cacheKey, null) : null)
            || guessCharacterUrl();

        if (!charUrl) {
            steps.push([STEP_FAIL, '캐릭터 페이지 주소를 자동으로 찾지 못했습니다']);
            renderCharInfoFailure(body, steps, cacheKey);
            return;
        }
        steps.push([STEP_OK, `대상 주소: ${charUrl}`]);

        // --- 2단계: 동일 출처 iframe에서 실제 렌더 결과 읽기 ---
        const iframeResult = await loadCharViaIframe(charUrl);
        if (iframeResult.blocks && iframeResult.blocks.length) {
            steps.push([STEP_OK, `숨김 iframe 렌더링으로 ${iframeResult.blocks.length}개 블록을 읽었습니다`]);
            if (cacheKey) GM_setValue(cacheKey, charUrl);
            renderCharInfoResult(body, iframeResult.blocks, steps, cacheKey);
            return;
        }
        steps.push([STEP_FAIL, `iframe 렌더링 실패: ${iframeResult.error || '내용 없음'}`]);

        // --- 3단계: GM_xmlhttpRequest로 HTML 받아 파싱 ---
        const htmlResult = await loadCharViaHttp(charUrl);
        if (htmlResult.blocks && htmlResult.blocks.length) {
            steps.push([STEP_OK, `HTML 파싱으로 ${htmlResult.blocks.length}개 블록을 얻었습니다 (${htmlResult.via})`]);
            if (cacheKey) GM_setValue(cacheKey, charUrl);
            renderCharInfoResult(body, htmlResult.blocks, steps, cacheKey);
            return;
        }
        steps.push([STEP_FAIL, `HTML 파싱 실패: ${htmlResult.error || '내용 없음'}`]);

        renderCharInfoFailure(body, steps, cacheKey);
    }

    // 동일 출처이므로 iframe 내부 DOM에 접근할 수 있다. 클라이언트 렌더가 끝날 때까지
    // 0.5초 간격으로 최대 8초 폴링한다. (X-Frame-Options 등으로 막히면 error로 빠짐)
    function loadCharViaIframe(url) {
        return new Promise((resolve) => {
            let settled = false;
            const ifr = document.createElement('iframe');
            ifr.setAttribute('aria-hidden', 'true');
            ifr.style.cssText = 'position:fixed; left:-10000px; top:0; width:1100px; height:900px; border:0; visibility:hidden;';

            let poll = null;
            const finish = (val) => {
                if (settled) return;
                settled = true;
                if (poll) clearInterval(poll);
                try { ifr.remove(); } catch (e) { /* 무시 */ }
                resolve(val);
            };

            ifr.addEventListener('load', () => {
                let tries = 0;
                poll = setInterval(() => {
                    tries++;
                    let doc = null;
                    try { doc = ifr.contentDocument; } catch (e) {
                        finish({ error: '동일 출처 접근이 차단되었습니다' });
                        return;
                    }
                    if (!doc || !doc.body) {
                        if (tries >= 16) finish({ error: '문서를 읽을 수 없습니다' });
                        return;
                    }

                    const md = extractMarkdownBlocks(doc);
                    if (md.length) { finish({ blocks: md }); return; }

                    if (tries >= 16) {
                        const prose = extractProseBlocks(doc);
                        finish(prose.length ? { blocks: prose } : { error: '렌더가 끝난 뒤에도 본문을 찾지 못했습니다' });
                    }
                }, 500);
            });

            ifr.addEventListener('error', () => finish({ error: 'iframe 로드 오류' }));
            setTimeout(() => finish({ error: '시간 초과(10초)' }), 10000);

            document.body.appendChild(ifr);
            ifr.src = url;
        });
    }

    async function loadCharViaHttp(url) {
        try {
            const res = await gmRequest(url);
            if (res.status && (res.status < 200 || res.status >= 400)) {
                return { error: `응답 코드 ${res.status}` };
            }
            const text = res.responseText || '';
            const doc = new DOMParser().parseFromString(text, 'text/html');

            const md = extractMarkdownBlocks(doc);
            if (md.length) return { blocks: md, via: 'markdown-body' };

            // Next.js 데이터 페이로드에서 캐릭터 객체를 찾아본다
            const fromPayload = extractCharFromHtmlPayload(text);
            if (fromPayload && fromPayload.length) return { blocks: fromPayload, via: '페이지 내장 데이터' };

            const prose = extractProseBlocks(doc);
            if (prose.length) return { blocks: prose, via: '본문 휴리스틱' };

            return { error: `HTML은 받았지만(${text.length}바이트) 본문이 비어 있습니다 — 클라이언트 렌더링 페이지` };
        } catch (err) {
            return { error: err && err.message ? err.message : String(err) };
        }
    }

    // 서버가 내려준 HTML 안의 스크립트 데이터(__NEXT_DATA__ 또는 스트리밍 페이로드)에서
    // 캐릭터 관련 긴 텍스트 필드를 추출한다.
    function extractCharFromHtmlPayload(html) {
        const sections = [];

        // (1) __NEXT_DATA__ 정식 JSON
        const nextMatch = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
        if (nextMatch) {
            try {
                const data = JSON.parse(nextMatch[1]);
                let best = null;
                deepWalk(data, (key, val) => {
                    if (!val || typeof val !== 'object' || Array.isArray(val)) return;
                    let hasName = false, total = 0;
                    for (const k in val) {
                        const v = val[k];
                        if (typeof v !== 'string') continue;
                        if (/^(name|title)$/i.test(k) && v.trim()) hasName = true;
                        if (v.length >= 40) total += v.length;
                    }
                    if (hasName && total >= 60 && (!best || total > best.total)) best = { total, obj: val };
                });
                if (best) return sectionsFromObject(best.obj);
            } catch (e) { /* 다음 방법으로 */ }
        }

        // (2) 스트리밍 페이로드: 이스케이프된 JSON 조각에서 알려진 키만 정규식으로 뽑아낸다
        const unescaped = html.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\u003c/gi, '<');
        const keys = [
            ['description', '소개'], ['world_view', '세계관'], ['worldview', '세계관'],
            ['creator_comment', '크리에이터 코멘트'], ['character_info', '캐릭터 설정'],
            ['greeting', '첫 메시지'], ['first_message', '첫 메시지'], ['persona', '캐릭터 설정']
        ];
        keys.forEach(([key, label]) => {
            const re = new RegExp('"' + key + '"\\s*:\\s*"([^"]{40,6000})"', 'i');
            const m = unescaped.match(re);
            if (m) {
                sections.push({
                    label,
                    html: `<div style="white-space:pre-wrap; line-height:1.75;">${escapeHtml(m[1])}</div>`
                });
            }
        });

        return sections;
    }

    // 클래스명에 의존하지 않는 최후의 수단: 충분히 긴 텍스트를 가진 말단 요소들을 본문으로 취급
    function extractProseBlocks(doc) {
        const candidates = [];
        const all = doc.querySelectorAll('div, section, article, p, span');
        for (const el of all) {
            const text = (el.textContent || '').trim();
            if (text.length < 150) continue;
            // 자식 요소가 많은 레이아웃 컨테이너는 제외 (본문이 아니라 페이지 전체일 가능성)
            if (el.querySelectorAll('div, section, article').length > 6) continue;
            candidates.push({ el, len: text.length });
        }

        // 서로 포함관계인 후보는 가장 안쪽만 남긴다
        const kept = candidates.filter(c => !candidates.some(o => o !== c && c.el.contains(o.el)));
        kept.sort((a, b) => b.len - a.len);

        return kept.slice(0, 6).map((c, i) => ({
            label: `본문 ${i + 1}`,
            html: `<div style="white-space:pre-wrap; line-height:1.75;">${escapeHtml((c.el.textContent || '').trim())}</div>`
        }));
    }

    function renderStepsHtml(steps) {
        const lines = steps.map(([kind, msg]) => {
            const cls = kind === STEP_OK ? 'cd-step-ok' : (kind === STEP_FAIL ? 'cd-step-fail' : 'cd-step-skip');
            return `<div class="${cls}">${escapeHtml(msg)}</div>`;
        }).join('');
        return `
            <details style="margin-top:14px;">
                <summary style="cursor:pointer; font-size:12px; color:#888;">🔍 어떻게 찾았는지 보기 (진단)</summary>
                <div class="cd-step-list">${lines}</div>
            </details>
        `;
    }

    function renderCharInfoResult(body, sections, steps, cacheKey) {
        renderCharInfoTabs(body, sections);
        const diag = document.createElement('div');
        diag.innerHTML = renderStepsHtml(steps);
        body.appendChild(diag);
    }

    function renderCharInfoFailure(body, steps, cacheKey) {
        body.innerHTML = `
            <div class="cd-charinfo-empty">
                캐릭터 정보를 가져오지 못했습니다.<br>
                아래 진단을 펼쳐보면 어느 단계에서 막혔는지 확인할 수 있고,
                <b>진단 탭</b>의 API 로그를 복사해 알려주시면 정확한 주소로 고정할 수 있습니다.
            </div>
            ${renderStepsHtml(steps)}
            ${renderManualLinkFooter(cacheKey)}
        `;
        attachManualLinkFooterEvents(body, cacheKey);
    }

    // window.__NEXT_DATA__ (Next.js 하이드레이션 데이터)를 재귀 탐색해서
    // 키 이름에 "character"가 들어가고 값이 UUID 형태인 항목을 찾아낸다. (휴리스틱, 실패 가능)
    function findCharacterIdFromNextData() {
        try {
            const dataScript = document.getElementById('__NEXT_DATA__');
            const nextData = dataScript ? JSON.parse(dataScript.textContent) : (window.__NEXT_DATA__ || null);
            if (!nextData) return null;

            const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            let found = null;

            function walk(obj, keyHint) {
                if (found || obj == null) return;
                if (typeof obj === 'string') {
                    if (uuidRe.test(obj) && /character/i.test(keyHint || '')) {
                        found = obj;
                    }
                    return;
                }
                if (typeof obj !== 'object') return;
                for (const k in obj) {
                    if (found) return;
                    walk(obj[k], k);
                }
            }

            walk(nextData, '');
            return found;
        } catch (e) {
            return null;
        }
    }

    // 찾은 HTML 문서에서 .markdown-body 요소들을 순서대로 수집하고,
    // 각 블록 바로 이전에 나오는 제목류 텍스트(예: "세계관", "크리에이터 코멘트")를 탭 이름으로 사용.
    function extractMarkdownBlocks(doc) {
        const markdownEls = Array.from(doc.querySelectorAll('.markdown-body'));
        return markdownEls.map((el, idx) => {
            let label = null;
            // 가까운 이전 형제/조상에서 짧은 제목 텍스트를 탐색
            let cursor = el.previousElementSibling;
            let hops = 0;
            while (cursor && hops < 4 && !label) {
                const t = cursor.textContent.trim();
                if (t && t.length <= 20) label = t;
                cursor = cursor.previousElementSibling;
                hops++;
            }
            if (!label) {
                const parent = el.closest('section, div');
                const heading = parent ? parent.querySelector('h1, h2, h3, h4') : null;
                if (heading) label = heading.textContent.trim();
            }
            return {
                label: label || `정보 ${idx + 1}`,
                html: el.innerHTML
            };
        }).filter(b => b.html && b.html.trim().length > 0);
    }

    function renderCharInfoTabs(body, blocks) {
        const tabsHtml = blocks.map((b, i) => `<button type="button" class="cd-charinfo-tab-btn ${i === 0 ? 'active' : ''}" data-idx="${i}">${escapeHtml(b.label)}</button>`).join('');
        const panesHtml = blocks.map((b, i) => `<div class="cd-charinfo-pane markdown-body ${i === 0 ? 'active' : ''}" data-idx="${i}">${b.html}</div>`).join('');

        body.innerHTML = `
            <div class="cd-charinfo-tabs">${tabsHtml}</div>
            <div class="cd-charinfo-panes">${panesHtml}</div>
        `;

        body.querySelectorAll('.cd-charinfo-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                body.querySelectorAll('.cd-charinfo-tab-btn').forEach(b => b.classList.remove('active'));
                body.querySelectorAll('.cd-charinfo-pane').forEach(p => p.classList.remove('active'));
                btn.classList.add('active');
                body.querySelector(`.cd-charinfo-pane[data-idx="${btn.getAttribute('data-idx')}"]`).classList.add('active');
            });
        });
    }

    function renderManualLinkFooter(cacheKey) {
        return `
            <div class="cd-field" style="margin-top:10px;">
                <input type="text" id="cd-charinfo-manual-input" placeholder="캐릭터 프로필 URL을 직접 입력해보세요">
            </div>
            <button type="button" class="cd-btn cd-btn-save" id="cd-charinfo-manual-submit" style="width:100%; margin-top:8px;">이 링크로 다시 시도</button>
        `;
    }

    function attachManualLinkFooterEvents(body, cacheKey) {
        const input = body.querySelector('#cd-charinfo-manual-input');
        const submitBtn = body.querySelector('#cd-charinfo-manual-submit');
        if (!submitBtn || !input) return;

        submitBtn.addEventListener('click', () => {
            const val = normalizeCharacterUrl(input.value.trim());
            if (!val) return;
            if (cacheKey) GM_setValue(cacheKey, val);
            loadCharInfo(body, val);
        });
    }

    // ===================== 케이브덕 숨김/차단 목록 수집 =====================
    // 이전 버전의 구조적 실패 원인 2가지:
    //  (1) 다이얼로그를 [role="dialog"] + 정확한 클래스명으로 찾았다. 케이브덕 모달이
    //      그 구조가 아니면 "창이 열려있지 않습니다"만 나오고 아무것도 못 했다.
    //  (2) 수집을 시작하려면 우리 패널의 버튼을 눌러야 했는데, 그 클릭이 케이브덕 모달의
    //      "바깥 클릭" 판정에 걸려서 모달이 닫혔다. 즉 원리적으로 성립할 수 없는 흐름이었다.
    //
    // 새 방식: 버튼을 누를 필요가 없다. 모달이 화면에 있는 동안 DOM 변화를 감시하면서
    // 화면에 보이는 @아이디를 계속 주워 저장소에 누적한다. 사용자는 목록만 넘겨보면 된다.
    let syncInProgress = false;
    let lastHarvestSignature = '';

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function normalizeHandle(raw) {
        return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
    }

    // 이 탐색은 DOM 변화마다 호출되므로 결과를 메모이즈한다.
    // body 직속 자식 수 / 다이얼로그 수가 그대로면 이전 결과를 그대로 재사용해서
    // getComputedStyle·innerText 같은 레이아웃 유발 연산을 매번 반복하지 않는다.
    // (React 포털 모달은 body 자식으로 붙기 때문에 이 값이 신뢰할 수 있는 변화 신호가 된다)
    let hiddenContainerCache = { key: null, el: null };

    function hiddenScanKey() {
        if (!document.body) return 'none';
        return document.body.children.length + ':' + document.querySelectorAll('[role="dialog"],[aria-modal="true"]').length;
    }

    // 숨김/차단 관리 UI로 보이는 컨테이너를 클래스명 없이 찾는다.
    // 판단 근거: "숨김"과 "차단" 두 탭 텍스트가 함께 있고, 해제 버튼 또는 @아이디가 보인다.
    function findHiddenListContainer() {
        const key = hiddenScanKey();
        if (hiddenContainerCache.key === key) {
            const cached = hiddenContainerCache.el;
            if (!cached || (document.body && document.body.contains(cached))) return cached;
        }

        const found = scanForHiddenListContainer();
        hiddenContainerCache = { key, el: found };
        return found;
    }

    function scanForHiddenListContainer() {
        const pools = [];
        document.querySelectorAll('[role="dialog"], [aria-modal="true"]').forEach(el => pools.push(el));

        // role 속성이 없는 커스텀 모달도 잡기 위해, 화면에 떠 있는 fixed 요소들을 후보에 추가
        if (pools.length === 0) {
            document.querySelectorAll('body > div, body > div > div').forEach(el => {
                try {
                    const cs = getComputedStyle(el);
                    if (cs.position === 'fixed' && el.offsetHeight > 200) pools.push(el);
                } catch (e) { /* 무시 */ }
            });
        }

        for (const el of pools) {
            if (el.closest('#cd-panel-container, #cd-charinfo-panel')) continue;
            const text = el.innerText || '';
            const hasTabs = text.includes('숨김') && text.includes('차단');
            const releaseCount = (text.match(/해제/g) || []).length;
            const handleCount = (text.match(/@[A-Za-z0-9._-]{2,}/g) || []).length;
            if (hasTabs && (releaseCount >= 1 || handleCount >= 1)) return el;
        }
        return null;
    }

    // 컨테이너 안의 @아이디를 정규식으로 전부 긁는다.
    // 클래스명에 의존하지 않으므로 케이브덕이 마크업을 바꿔도 계속 동작한다.
    function collectHandlesFromContainer(container) {
        const text = container.innerText || '';
        const found = text.match(/@[A-Za-z0-9._-]{2,}/g) || [];
        return found.map(normalizeHandle).filter(Boolean);
    }

    // 화면에 모달이 보이는 동안 계속 호출되는 수동 수집기. 새로 발견된 것만 저장한다.
    function harvestHiddenListPassively() {
        const container = findHiddenListContainer();
        const statusEl = document.getElementById('cd-harvest-status');
        if (!container) return false;

        const handles = collectHandlesFromContainer(container);
        if (handles.length === 0) return false;

        const signature = handles.join('|');
        if (signature === lastHarvestSignature) return false; // 같은 화면 반복 처리 방지
        lastHarvestSignature = signature;

        const existing = new Set(harvestedHandles);
        let added = 0;
        handles.forEach(h => {
            if (!existing.has(h)) {
                existing.add(h);
                harvestedHandles.push(h);
                added++;
            }
        });

        if (added > 0) {
            GM_setValue(HIDDEN_KEY, harvestedHandles);
            renderHarvestBox();
            if (statusEl) statusEl.textContent = `방금 ${added}명 추가 수집 (누적 ${harvestedHandles.length}명)`;
        }

        // 자동 페이지 넘기기를 켠 경우에만 페이지네이션을 스크립트가 조작
        if (config.autoPaginateSync && !syncInProgress) {
            autoPaginateHiddenList(container);
        }
        return added > 0;
    }

    // 컨테이너 안에서 "다음 페이지" 성격의 버튼을 찾는다 (숫자/화살표 버튼 중 마지막).
    function findNextPageButton(container) {
        const buttons = Array.from(container.querySelectorAll('button, [role="button"]'));
        // aria-label에 next/다음이 있는 것 우선
        const labeled = buttons.find(b => /next|다음/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')));
        if (labeled && !labeled.disabled && !labeled.classList.contains('invisible')) return labeled;

        // 페이지네이션 행 추정: 숫자만 들어있는 버튼이 2개 이상 있는 부모
        const numeric = buttons.filter(b => /^\d+$/.test((b.textContent || '').trim()));
        if (numeric.length >= 2) {
            const row = numeric[0].parentElement;
            if (row) {
                const rowButtons = Array.from(row.querySelectorAll('button'));
                const last = rowButtons[rowButtons.length - 1];
                if (last && !last.disabled && !last.classList.contains('invisible')) return last;
            }
        }
        return null;
    }

    async function autoPaginateHiddenList(container) {
        if (syncInProgress) return;
        syncInProgress = true;
        try {
            for (let i = 0; i < 25; i++) {
                const nextBtn = findNextPageButton(container);
                if (!nextBtn) break;
                nextBtn.click();          // 모달 내부 클릭이므로 모달이 닫히지 않는다
                await sleep(600);
                if (!document.body.contains(container)) break;
                lastHarvestSignature = ''; // 새 페이지는 다시 수집 대상
                harvestOnce(container);
            }
        } catch (e) {
            /* 페이지네이션 구조가 다르면 조용히 포기하고 수동 수집만 유지 */
        } finally {
            syncInProgress = false;
        }
    }

    function harvestOnce(container) {
        const handles = collectHandlesFromContainer(container);
        const existing = new Set(harvestedHandles);
        let added = 0;
        handles.forEach(h => {
            if (!existing.has(h)) { existing.add(h); harvestedHandles.push(h); added++; }
        });
        if (added > 0) {
            GM_setValue(HIDDEN_KEY, harvestedHandles);
            renderHarvestBox();
        }
        return added;
    }

    function renderHarvestBox() {
        const box = document.getElementById('cd-harvest-box');
        const statusEl = document.getElementById('cd-harvest-status');
        if (!box) return;

        if (harvestedHandles.length === 0) {
            box.innerHTML = `<span style="color:#666;">아직 수집된 항목이 없습니다. 케이브덕 우측 상단 메뉴에서 "숨김/차단 관리"를 열고 목록을 넘겨보세요.</span>`;
        } else {
            box.innerHTML = harvestedHandles
                .map(h => `<span class="cd-harvest-pill">@${escapeHtml(h)}</span>`)
                .join('');
        }
        if (statusEl && !statusEl.textContent) {
            statusEl.textContent = `누적 수집: ${harvestedHandles.length}명`;
        } else if (statusEl) {
            statusEl.textContent = statusEl.textContent.replace(/누적 \d+명/, `누적 ${harvestedHandles.length}명`);
        }
    }

    // 수집분을 실제 차단 목록(config.blockedCreators)으로 옮긴다.
    function applyHarvestedToBlockList(notify) {
        const existing = config.blockedCreators.split(',').map(s => s.trim()).filter(Boolean);
        const existingSet = new Set(existing.map(normalizeHandle));
        let added = 0;

        harvestedHandles.forEach(h => {
            if (!existingSet.has(h)) {
                existing.push(h);
                existingSet.add(h);
                added++;
            }
        });

        config.blockedCreators = existing.join(', ');
        GM_setValue(CONFIG_KEY, config);
        if (chipRenderers['blockedCreators']) chipRenderers['blockedCreators']();
        applyAll();

        const resultEl = document.getElementById('cd-sync-hidden-result');
        if (resultEl) {
            resultEl.textContent = added > 0
                ? `✅ ${added}명을 차단 목록에 추가했습니다. (수집분 ${harvestedHandles.length}명 중)`
                : `✅ 수집분 ${harvestedHandles.length}명은 모두 이미 차단 목록에 있습니다.`;
        }
        if (notify) showFeedbackMessage(`차단 목록에 ${added}명 추가`);
        return added;
    }

    // 학습된 목록 API가 있으면 모달을 열지 않고 전체 목록을 직접 받아온다.
    async function fetchHiddenListViaApi() {
        const resultEl = document.getElementById('cd-sync-hidden-result');
        const recipe = learnedRecipes.hiddenList;

        if (!recipe || !recipe.url) {
            if (resultEl) {
                resultEl.textContent = '⚠️ 아직 목록 API를 학습하지 못했습니다. 케이브덕에서 "숨김/차단 관리"를 한 번 열어주시면 그때 주소를 학습합니다.';
            }
            return;
        }

        if (resultEl) resultEl.textContent = '학습된 API로 목록을 받아오는 중...';

        const collected = new Set(harvestedHandles);
        let pages = 0;

        try {
            for (let page = 1; page <= 20; page++) {
                const url = buildPagedUrl(recipe.url, page);
                const res = await gmRequest(url, { method: recipe.method || 'GET', headers: recipe.headers });
                if (!res || res.status < 200 || res.status >= 400) break;

                let json = null;
                try { json = JSON.parse(res.responseText); } catch (e) { break; }

                const before = collected.size;
                harvestHandlesFromJson(json, collected);
                pages++;
                if (collected.size === before) break; // 더 이상 새 항목이 없으면 종료
            }

            harvestedHandles = Array.from(collected);
            GM_setValue(HIDDEN_KEY, harvestedHandles);
            renderHarvestBox();

            if (resultEl) {
                resultEl.textContent = `🛰 API 응답 ${pages}페이지에서 총 ${harvestedHandles.length}명을 확보했습니다. 아래 "수집분을 차단목록에 넣기"를 눌러 적용하세요.`;
            }
        } catch (err) {
            if (resultEl) resultEl.textContent = '⚠️ API 요청 실패: ' + (err && err.message ? err.message : String(err));
        }
    }

    function buildPagedUrl(baseUrl, page) {
        try {
            const u = new URL(baseUrl, location.origin);
            if (u.searchParams.has('page')) u.searchParams.set('page', String(page));
            else if (u.searchParams.has('offset')) u.searchParams.set('offset', String((page - 1) * 20));
            else u.searchParams.set('page', String(page));
            return u.toString();
        } catch (e) {
            return baseUrl;
        }
    }

    // 응답 JSON 어디에 있든 사용자명/핸들처럼 보이는 값을 모은다.
    function harvestHandlesFromJson(json, collectedSet) {
        deepWalk(json, (key, val) => {
            if (typeof val !== 'string') return;
            if (!/^(username|user_name|handle|slug|nickname|creator_?name|display_?name|id)$/i.test(key)) return;
            const norm = normalizeHandle(val);
            if (norm && norm.length >= 2 && /^[a-z0-9._-]+$/i.test(norm)) collectedSet.add(norm);
        });
    }

    // ===================== 응답 속도 실측 (모델 체감 상태) =====================
    // 케이브덕이 어떤 모델을 쓰는지, 그 모델의 "현재 품질 점수"는 외부에 공개되지 않는다.
    // (Anthropic/Google 모두 장애 여부만 공개하고 품질 수치는 제공하지 않는다.)
    // 그래서 실제로 신뢰할 수 있는 지표는 "내 요청이 지금 얼마나 빨리 돌아오는가"뿐이다.
    // 스니퍼가 채팅 응답 요청의 TTFB(첫 응답까지)와 초당 생성량을 매번 기록한다.
    let metricsRenderTimer = null;

    function scheduleMetricsRender() {
        if (metricsRenderTimer) clearTimeout(metricsRenderTimer);
        metricsRenderTimer = setTimeout(renderMetrics, 400);
    }

    function median(arr) {
        if (!arr.length) return 0;
        const s = arr.slice().sort((a, b) => a - b);
        const mid = Math.floor(s.length / 2);
        return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
    }

    function renderMetrics() {
        const chart = document.getElementById('cd-metric-chart');
        const scoreEl = document.getElementById('cd-metric-score');
        const summaryEl = document.getElementById('cd-metric-summary');
        const tableEl = document.getElementById('cd-metric-table');
        if (!chart || !scoreEl) return;

        if (metrics.length === 0) {
            chart.innerHTML = '';
            scoreEl.textContent = '--';
            scoreEl.className = 'cd-metric-score cd-metric-grade-mid';
            if (summaryEl) summaryEl.textContent = '아직 측정된 응답이 없습니다. 채팅을 한 번 주고받으면 기록이 쌓입니다.';
            if (tableEl) tableEl.innerHTML = '';
            return;
        }

        const recent = metrics.slice(-40);
        const ttfbs = metrics.map(m => m.ttfb);
        const baselineTtfb = median(ttfbs);
        const recentTtfb = median(recent.slice(-5).map(m => m.ttfb));
        const cpsList = metrics.map(m => m.cps).filter(v => v > 0);
        const baselineCps = median(cpsList);
        const recentCps = median(recent.slice(-5).map(m => m.cps).filter(v => v > 0));

        // 점수: 내 과거 중간값 대비 최근 5회가 얼마나 빠른지 (100 = 평소와 동일, 그 이상이면 평소보다 빠름)
        let score = 50;
        if (baselineTtfb > 0 && recentTtfb > 0) {
            const ratio = baselineTtfb / recentTtfb;   // 1보다 크면 평소보다 빠름
            score = Math.max(0, Math.min(100, Math.round(50 * ratio + (recentCps && baselineCps ? 25 * (recentCps / baselineCps) : 25))));
        }

        const gradeClass = score >= 70 ? 'cd-metric-grade-good' : (score >= 45 ? 'cd-metric-grade-mid' : 'cd-metric-grade-bad');
        scoreEl.textContent = String(score);
        scoreEl.className = 'cd-metric-score ' + gradeClass;

        if (summaryEl) {
            const verdict = score >= 70 ? '평소보다 빠릿합니다' : (score >= 45 ? '평소와 비슷합니다' : '평소보다 느립니다');
            summaryEl.innerHTML = `최근 응답 첫 반응 <b>${recentTtfb}ms</b> · 내 평소 중간값 <b>${baselineTtfb}ms</b> → <b>${verdict}</b>`;
        }

        // 막대 그래프: TTFB가 낮을수록 높은 막대(=좋음)로 그린다
        const maxTtfb = Math.max.apply(null, recent.map(m => m.ttfb)) || 1;
        chart.innerHTML = recent.map(m => {
            const goodness = 1 - (m.ttfb / maxTtfb);          // 0~1
            const h = Math.max(6, Math.round(goodness * 100)); // 퍼센트 높이
            const cls = goodness > 0.6 ? '' : (goodness > 0.3 ? ' cd-chart-bar-mid' : ' cd-chart-bar-bad');
            const when = new Date(m.ts).toLocaleTimeString();
            return `<div class="cd-chart-bar${cls}" style="height:${h}%;" title="${when} · 첫반응 ${m.ttfb}ms · ${m.cps}자/초"></div>`;
        }).join('');

        if (tableEl) {
            tableEl.innerHTML = `
                <tr><td>측정된 응답 수</td><td>${metrics.length}회</td></tr>
                <tr><td>첫 반응 중간값</td><td>${baselineTtfb} ms</td></tr>
                <tr><td>최근 5회 첫 반응</td><td>${recentTtfb} ms</td></tr>
                <tr><td>생성 속도 중간값</td><td>${baselineCps} 자/초</td></tr>
                <tr><td>마지막 측정</td><td>${new Date(metrics[metrics.length - 1].ts).toLocaleString()}</td></tr>
            `;
        }
    }

    // ===================== 출석 도우미 =====================
    // 케이브덕 출석 엔드포인트는 공개 문서가 없다. 그래서 추측해서 요청을 보내는 대신,
    // 사용자가 화면에서 직접 출석을 한 번 누를 때 그 요청을 스니퍼가 학습하고,
    // 이후에는 같은 요청을 재현하는 방식으로 동작한다. (추측으로 아무 주소나 찌르지 않는다)
    function renderAttendanceStatus() {
        const el = document.getElementById('cd-attend-status');
        if (!el) return;

        const recipe = learnedRecipes.attendance;
        const last = GM_getValue('caveduck_last_attendance', null);
        const lastText = last ? `마지막 실행: ${new Date(last).toLocaleString()}` : '아직 실행 기록 없음';

        if (!recipe) {
            el.innerHTML = `<span style="color:#ffb347;">아직 출석 요청을 학습하지 못했습니다.</span> 케이브덕 화면에서 출석을 한 번 직접 눌러주세요. · ${lastText}`;
        } else {
            el.innerHTML = `<span style="color:#3ddc73;">학습 완료</span> — <code style="font-size:10.5px; color:#888;">${escapeHtml(recipe.method)} ${escapeHtml(String(recipe.url).slice(0, 70))}</code> · ${lastText}`;
        }
    }

    async function runAttendance(manual) {
        const el = document.getElementById('cd-attend-status');
        const recipe = learnedRecipes.attendance;

        if (!recipe || !recipe.url) {
            if (manual) {
                showFeedbackMessage('아직 출석 요청을 학습하지 못했습니다. 케이브덕에서 출석을 한 번 눌러주세요.');
                // 학습이 없으면 화면의 버튼을 찾아 눌러보는 쪽으로 우회
                findAndClickAttendanceButton();
            }
            return;
        }

        try {
            const res = await gmRequest(recipe.url, {
                method: recipe.method || 'POST',
                headers: recipe.headers,
                data: recipe.body || undefined
            });
            const ok = res.status >= 200 && res.status < 400;
            GM_setValue('caveduck_last_attendance', Date.now());
            renderAttendanceStatus();

            if (el) {
                el.innerHTML += `<br><span class="${ok ? 'cd-diag-ok' : 'cd-diag-bad'}">응답 ${res.status}</span> ${escapeHtml((res.responseText || '').slice(0, 120))}`;
            }
            if (manual) showFeedbackMessage(ok ? '출석 요청을 보냈습니다.' : `출석 요청 실패 (${res.status})`);
        } catch (err) {
            if (manual) showFeedbackMessage('출석 요청 중 오류: ' + (err && err.message ? err.message : String(err)));
        }
    }

    // 화면에 실제로 출석 버튼이 떠 있으면 그것을 눌러준다 (가장 정직한 방법 - 사이트의 원래 흐름을 그대로 탄다)
    function findAndClickAttendanceButton() {
        const keywords = ['출석체크', '출석 체크', '출석하기', '출석', '보상 받기', '받기'];
        const clickable = Array.from(document.querySelectorAll('button, [role="button"], a'));

        for (const kw of keywords) {
            const target = clickable.find(el => {
                if (el.closest('#cd-panel-container, #cd-charinfo-panel')) return false;
                const t = (el.innerText || '').trim();
                return t === kw || (t.length <= 12 && t.includes(kw));
            });
            if (target) {
                target.click();
                showFeedbackMessage(`화면의 "${(target.innerText || '').trim()}" 버튼을 눌렀습니다. 이 요청을 학습합니다.`);
                setTimeout(renderAttendanceStatus, 1500);
                return true;
            }
        }
        showFeedbackMessage('화면에서 출석 관련 버튼을 찾지 못했습니다. 출석 화면을 먼저 열어주세요.');
        return false;
    }

    function maybeRunAutoAttendance() {
        if (!config.autoAttendance) return;
        if (!learnedRecipes.attendance) return;

        const last = GM_getValue('caveduck_last_attendance', 0);
        const lastDay = last ? new Date(last).toDateString() : null;
        if (lastDay === new Date().toDateString()) return; // 오늘 이미 실행

        runAttendance(false);
    }

    // ===================== 진단 / API 로그 =====================
    function renderDiagLog() {
        const logEl = document.getElementById('cd-diag-log');
        const summaryEl = document.getElementById('cd-diag-summary');
        if (!logEl) return;

        if (summaryEl) {
            const counts = { character: 0, talk: 0, hidden: 0, attendance: 0 };
            netLog.forEach(e => e.tags.forEach(t => { if (counts[t] !== undefined) counts[t]++; }));
            summaryEl.innerHTML = `
                관찰된 요청 <b>${netLog.length}</b>건 · JSON 캐시 <b>${jsonCache.length}</b>건<br>
                캐릭터 <b>${counts.character}</b> · 채팅 <b>${counts.talk}</b> · 숨김/차단 <b>${counts.hidden}</b> · 출석 <b>${counts.attendance}</b><br>
                학습된 레시피: ${Object.keys(learnedRecipes).length ? escapeHtml(Object.keys(learnedRecipes).join(', ')) : '없음'}
            `;
        }

        if (netLog.length === 0) {
            logEl.innerHTML = `<div class="cd-diag-line">아직 관찰된 요청이 없습니다. 페이지를 새로고침하거나 캐릭터/채팅 화면을 이동해보세요.</div>`;
            return;
        }

        logEl.innerHTML = netLog.map(e => {
            const statusCls = (e.status >= 200 && e.status < 400) ? 'cd-diag-ok' : 'cd-diag-bad';
            const tags = e.tags.map(t => `<span class="cd-diag-tag">${t}</span>`).join('');
            const timing = e.ttfb ? ` · ${Math.round(e.ttfb)}ms` : '';
            const bytes = e.bytes ? ` · ${e.bytes}B` : '';
            let shortUrl = e.url;
            try { const u = new URL(e.url, location.origin); shortUrl = u.pathname + (u.search || ''); } catch (err) { /* 원문 유지 */ }
            return `<div class="cd-diag-line">${tags}<b>${escapeHtml(e.method)}</b> <span class="${statusCls}">${e.status}</span>${timing}${bytes}<br>${escapeHtml(shortUrl)}</div>`;
        }).join('');
    }

    // 사용자가 그대로 복사해서 공유할 수 있는 텍스트 리포트.
    // 인증 토큰이 새어나가지 않도록 헤더 값은 절대 포함하지 않는다.
    function buildDiagReport() {
        const lines = [];
        lines.push('=== 케이브덕 매니저 진단 리포트 ===');
        lines.push('시각: ' + new Date().toLocaleString());
        lines.push('페이지: ' + location.pathname);
        lines.push('학습된 레시피: ' + (Object.keys(learnedRecipes).join(', ') || '없음'));
        lines.push('측정된 응답 수: ' + metrics.length);
        lines.push('수집된 숨김/차단 핸들 수: ' + harvestedHandles.length);
        lines.push('');
        lines.push('--- 관찰된 요청 (최신순, 헤더/본문 제외) ---');
        netLog.forEach(e => {
            let shortUrl = e.url;
            try { const u = new URL(e.url, location.origin); shortUrl = u.origin + u.pathname + (u.search || ''); } catch (err) { /* 원문 유지 */ }
            lines.push(`[${e.tags.join(',') || '-'}] ${e.method} ${e.status} ${shortUrl}`);
        });
        return lines.join('\n');
    }

    // 정규식 특수문자 이스케이프 (사용자가 입력한 태그에 정규식 메타문자가 있어도 안전하게 처리)
    function escapeRegExp(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // 태그 목록으로부터 매칭 함수를 미리 만들어둔다 (정규식을 카드마다 새로 만들지 않고 1회만 컴파일).
    // broadMatch=false(기본): "단어" 단위로만 매칭 (예: 'bl' 태그가 'блабла' 같은 텍스트 일부에 우연히 걸리는 오탐 방지)
    // broadMatch=true: 부분 일치도 허용해 제목/소개란에서 더 포괄적으로 탐지
    function buildTagMatcher(tagList, broadMatch) {
        if (broadMatch) {
            return (bodyText) => tagList.filter(tag => bodyText.includes(tag));
        }
        const compiled = tagList.map(tag => ({
            tag,
            re: new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(tag)}([^\\p{L}\\p{N}]|$)`, 'iu')
        }));
        return (bodyText) => compiled.filter(c => c.re.test(bodyText)).map(c => c.tag);
    }

    function applyAll() {
        const prefTagsList = config.preferTags.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        const blockTagsList = config.blockedTags.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        // 제작자 차단 목록은 반드시 @를 떼고 비교한다.
        // 케이브덕 숨김/차단 목록은 "@zzazang" 형태로 표시되는데, 카드에서는 "zzazang"으로 표기되는
        // 경우가 있어서 @가 붙은 채로 비교하면 영원히 매칭되지 않았다. (이전 버전의 실제 버그)
        const blockCreatorsList = config.blockedCreators
            .split(',')
            .map(s => normalizeHandle(s))
            .filter(Boolean);

        const matchPrefTags = buildTagMatcher(prefTagsList, config.preferBroadMatch);
        const matchBlockTags = buildTagMatcher(blockTagsList, config.blockedBroadMatch);

        stats = { total: 0, masked: 0, highlight: 0, creatorBlocked: 0 };

        // 5-1. 배너 및 섹션 제목 노출 제어 (글씨 및 레이아웃 통째로 영구 삭제)
        const banners = document.querySelectorAll('.swiper-container, [class*="banner" i], [class*="swiper" i]');
        banners.forEach(b => {
            if (b.closest('#cd-panel, #cd-toggle-btn')) return;
            b.style.setProperty('display', config.hideBanner ? 'none' : '', 'important');
        });

        // 메인 페이지의 섹션 제목들 (예: "오늘은 어떤 인생을 플레이할까?", "선과 악이 뒤섞인 이야기" 등)
        const sectionTitles = document.querySelectorAll('h3.mb-4.truncate.text-lg.font-semibold');
        sectionTitles.forEach(h => {
            if (h.closest('#cd-panel, #cd-toggle-btn')) return;
            h.style.setProperty('display', config.hideBanner ? 'none' : '', 'important');
        });

        // 5-2. 개별 캐릭터 카드 분석
        const cards = document.querySelectorAll('a[href*="/character/"], a[href*="/characters/"]');

        cards.forEach(card => {
            if (card.closest('#cd-panel, #cd-toggle-btn')) return;

            stats.total++;

            // 상태 초기화
            card.style.display = '';
            card.classList.remove('cd-highlight-card', 'cd-tag-masked-card', 'cd-creator-blocked-card');
            card.querySelectorAll('.cd-blur-target').forEach(el => el.classList.remove('cd-blur-target'));
            const oldBadge = card.querySelector('.cd-filter-badge');
            if (oldBadge) oldBadge.remove();

            const { creator: creatorText, body: bodyText } = splitCardText(card);

            // (A) 제작자 차단 - 계정명/슬러그 매칭 시 카드 전체를 완전히 숨김 (가장 우선순위 높음)
            if (blockCreatorsList.length > 0) {
                const normalizedCreator = normalizeHandle(creatorText);
                const matchedCreators = blockCreatorsList.filter(name =>
                    normalizedCreator === name || normalizedCreator.includes(name)
                );
                if (matchedCreators.length > 0) {
                    card.classList.add('cd-creator-blocked-card');
                    stats.creatorBlocked++;
                    return; // 완전 숨김이므로 이후 처리 불필요
                }
            }

            // (B) 차단 태그 필터링 - 제목/소개란(본문)에서만 검사, 제작자명은 검사하지 않음
            let isTagBlocked = false;
            let matchedBlockTags = [];
            if (blockTagsList.length > 0) {
                matchedBlockTags = matchBlockTags(bodyText);
                isTagBlocked = matchedBlockTags.length > 0;
            }

            if (isTagBlocked) {
                card.classList.add('cd-tag-masked-card');

                // 블러 대상은 "본문(제목/소개)" 요소로만 한정. 제작자 표기 라인은 절대 건드리지 않음.
                const titleEl = card.querySelector('.truncate.leading-tight.font-bold');
                const descEl = card.querySelector('.text-dgray-400.truncate.text-xs');
                [titleEl, descEl].forEach(el => {
                    if (el) el.classList.add('cd-blur-target');
                });

                attachFilterBadge(card, 'blocked-tag', matchedBlockTags);
                stats.masked++;
                return; // 블라인드 대상 카드는 선호 강조 처리를 회피
            }

            // (C) 선호 태그 필터링 - 제목/소개란(본문)에서만 검사
            let isPreferred = false;
            let matchedPrefTags = [];
            if (prefTagsList.length > 0) {
                matchedPrefTags = matchPrefTags(bodyText);
                isPreferred = matchedPrefTags.length > 0;
            }

            if (isPreferred) {
                card.classList.add('cd-highlight-card');
                attachFilterBadge(card, 'highlight', matchedPrefTags);
                stats.highlight++;
            }
        });

        updatePreview(stats);
    }

    function startObserver() {
        let utilityTimeout = null;

        const observer = new MutationObserver((mutations) => {
            // 성능 최적화: mutation 레코드마다 closest()로 트리를 거슬러 올라가는 대신,
            // addedNodes 존재 여부만 빠르게 훑는다. (채팅 스트리밍 중에는 mutation이 초당 수십 건씩
            // 발생할 수 있어서, 레코드마다 DOM 트리 탐색을 하면 체감 성능 저하의 주요 원인이 된다.)
            let shouldUpdate = false;
            for (let i = 0; i < mutations.length; i++) {
                if (mutations[i].addedNodes.length > 0) {
                    shouldUpdate = true;
                    break;
                }
            }

            if (!shouldUpdate) return;

            // 실시간 리더 센서 및 유틸리티 상시 인젝터 가동 (디바운스로 부하 억제)
            if (utilityTimeout) clearTimeout(utilityTimeout);
            utilityTimeout = setTimeout(() => {
                injectChatroomUtility();

                // 케이브덕 "숨김/차단 관리" 창이 화면에 있는 동안 조용히 계속 수집.
                // 우리 패널을 누를 필요가 없으므로 케이브덕 모달이 닫히지 않는다.
                if (config.syncCaveduckHidden) {
                    harvestHiddenListPassively();
                }

                // 케이브덕 모달이 열려 있으면 우리 오버레이(어두운 배경)를 걷어서
                // 모달을 가리거나 클릭을 훔치지 않게 한다.
                updateOverlaySuppression();
            }, 300);

            if (updateTimeout) clearTimeout(updateTimeout);
            updateTimeout = setTimeout(applyAll, 250); // 0.25초 부하 억제
        });

        observer.observe(document.body, { childList: true, subtree: true });
    }

    // 케이브덕 모달이 열려 있는 동안에는 우리 오버레이를 비활성화한다.
    // (오버레이가 화면 전체를 덮고 있으면 모달의 버튼 클릭 자체가 우리 쪽으로 먹혀버린다)
    function updateOverlaySuppression() {
        const overlay = document.getElementById('cd-overlay');
        if (!overlay) return;
        const modalOpen = !!findHiddenListContainer();
        if (modalOpen) {
            overlay.style.setProperty('pointer-events', 'none', 'important');
            overlay.style.setProperty('background', 'transparent', 'important');
            overlay.style.setProperty('backdrop-filter', 'none', 'important');
        } else {
            overlay.style.removeProperty('pointer-events');
            overlay.style.removeProperty('background');
            overlay.style.removeProperty('backdrop-filter');
        }
    }

    function init() {
        createUI();
        setTimeout(() => {
            applyAll();
            refreshServerStatus();
            startObserver();
            maybeRunAutoAttendance();
        }, 800);
    }

    // 네트워크 후킹은 페이지 스크립트보다 먼저 걸어야 초기 로딩 요청까지 관찰할 수 있다.
    // 그래서 @run-at을 document-start로 옮기고, 여기서 즉시 설치한다.
    installNetworkSniffer();

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        init();
    } else {
        window.addEventListener('DOMContentLoaded', init);
    }
})();
