// ==UserScript==
// @name         케이브덕 커스텀 매니저
// @namespace    http://tampermonkey.net/
// @version      15.0
// @description  우측 고정 리사이즈 가능한 슬라이드 설정 패널, 메인 배너/섹션 제목 숨기기, 단어경계/포괄 태그 매칭 선택, 제작자 차단(케이브덕 숨김목록 동기화 지원), 메모 검색/불러오기, 채팅방 캐릭터 정보 사이드 패널(GM_xmlhttpRequest 기반), 서버 알리미(Claude/Gemini), 성능 최적화
// @match        *://caveduck.io/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @connect      status.claude.com
// @connect      aistudio.google.com
// @connect      caveduck.io
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const CONFIG_KEY = 'caveduck_premium_manager_config';
    const MEMO_KEY = 'caveduck_premium_manager_memos';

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
        syncCaveduckHidden: false  // 케이브덕 자체 "차단·숨김 관리" 목록 자동 동기화 여부
    };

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
    let stats = { total: 0, masked: 0, highlight: 0 };
    let memoSearchQuery = '';   // 메모 검색창 현재 입력값
    let chipRenderers = {};    // configKey별 칩 UI 재렌더 함수 저장소 (외부 함수에서 동기화 후 갱신용)
    let editingMemoId = null;  // 현재 "불러오기"로 수정 중인 메모 ID (null이면 신규 작성 모드)
    let updateTimeout = null;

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

    GM_addStyle(`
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
    `);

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
                    <svg viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                    내정보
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

                        <div class="cd-row" style="margin-top:10px;">
                            <input type="checkbox" id="cd-syncCaveduckHidden" ${config.syncCaveduckHidden ? 'checked' : ''}>
                            <label for="cd-syncCaveduckHidden" style="font-size:12px;">케이브덕 자체 숨김/차단 목록 자동 동기화</label>
                        </div>
                        <button type="button" class="cd-btn cd-btn-save" id="cd-sync-hidden-btn" style="width:100%; margin-top:8px; padding:7px;">🔄 지금 동기화하기</button>
                        <span class="cd-help">케이브덕의 <b>"차단·숨김 관리"</b> 창을 먼저 열어두신 상태에서 이 버튼을 누르면, 그 목록에 있는 제작자들을 자동으로 페이지를 넘기며 긁어와 위 목록에 추가합니다. 체크박스를 켜두면 그 창이 열릴 때마다 자동으로 동기화를 시도합니다.</span>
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
                    <div id="cd-charinfo-preview-body" style="margin-top:12px; font-size:12.5px;"></div>
                </div>

                <!-- 4. 내정보 탭 -->
                <div id="cd-tab-myinfo" class="cd-tab-content">
                    <div class="cd-panel-header">서버 알리미</div>
                    <div style="font-size:12px; color:#888; line-height:1.6; margin-bottom:14px;">
                        클로드와 제미니(구글 AI 스튜디오) 서버 상태를 실시간으로 한눈에 확인합니다.
                    </div>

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
                            <span class="cd-status-name">Gemini (Google AI Studio)</span>
                        </div>
                        <div class="cd-status-desc">확인 중...</div>
                    </div>

                    <button type="button" class="cd-btn cd-btn-save" id="cd-status-refresh-btn" style="width:100%; margin-top:10px;">🔄 지금 다시 확인하기</button>
                    <div style="font-size:11px; color:#666; margin-top:10px; line-height:1.5;">
                        출처: <a href="https://status.claude.com" target="_blank" style="color:#888;">status.claude.com</a> · <a href="https://aistudio.google.com/status" target="_blank" style="color:#888;">aistudio.google.com/status</a>
                    </div>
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
            });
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
        panelContainer.querySelector('#cd-sync-hidden-btn').addEventListener('click', () => {
            syncBlockedCreatorsFromDialog(true);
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
            loadCharInfoContent(previewBody);
        });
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

    function gmRequest(url) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                timeout: 10000,
                onload: (res) => resolve(res),
                onerror: (err) => reject(err),
                ontimeout: () => reject(new Error('timeout'))
            });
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
            // Google 쪽은 공식 JSON API가 공개되어 있지 않아, 상태 페이지 HTML을 긁어 텍스트 기반으로 최선 추정한다.
            const res = await gmRequest('https://aistudio.google.com/status');
            const html = res.responseText.toLowerCase();

            let indicator = 'none';
            let description = '정상 운영 중으로 보입니다';

            if (/(outage|major disruption|서비스 중단|장애)/.test(html)) {
                indicator = 'major';
                description = '장애/중단 신호가 감지되었습니다';
            } else if (/(degraded|disruption|partial|지연|저하)/.test(html)) {
                indicator = 'minor';
                description = '일부 성능 저하 신호가 감지되었습니다';
            } else if (/(operational|정상)/.test(html)) {
                indicator = 'none';
                description = '정상 운영 중';
            } else {
                // 페이지 텍스트만으로 명확히 판별하지 못한 경우
                indicator = 'unknown';
                description = '상태 페이지 접속은 되었지만 지표를 명확히 읽지 못했습니다';
            }

            applyStatusIndicator(dot, desc, indicator, description);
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
            if (opening) loadCharInfoContent();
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

    // 현재 talk UUID를 기준으로 캐릭터 ID를 추정한 뒤, 프로필 페이지를 fetch해서
    // markdown-body 콘텐츠(세계관/코멘트 등)를 추출해 패널에 렌더링한다.
    // targetBody를 생략하면 플로팅 사이드 패널(#cd-charinfo-body)에, 넘기면 그 요소 안에 렌더링한다
    // (설정 매니저 창 안의 "미리보기" 버튼이 이 파라미터를 사용).
    async function loadCharInfoContent(targetBody) {
        const body = targetBody || document.getElementById('cd-charinfo-body');
        if (!body) return;

        const talkMatch = location.pathname.match(/\/talk\/([a-f0-9-]{8,})/i);
        const talkId = talkMatch ? talkMatch[1] : null;
        const cacheKey = talkId ? `cd_char_url_${talkId}` : null;

        // 1) 사용자가 이전에 수동으로 입력해둔 캐릭터 URL이 있으면 우선 사용
        let charUrl = cacheKey ? GM_getValue(cacheKey, null) : null;

        // 2) window.__NEXT_DATA__ 안에서 캐릭터 관련 UUID를 추정 탐색 (Next.js SSR 데이터)
        if (!charUrl) {
            const foundId = findCharacterIdFromNextData();
            if (foundId) {
                charUrl = `https://caveduck.io/ko/characters/${foundId}`;
            }
        }

        if (!charUrl) {
            renderManualCharUrlPrompt(body, cacheKey);
            return;
        }

        await loadCharInfoContentWithUrl(charUrl, body, cacheKey);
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

    function renderManualCharUrlPrompt(body, cacheKey) {
        body.innerHTML = `
            <div class="cd-charinfo-empty">
                이 캐릭터의 프로필 페이지를 자동으로 찾지 못했어요.<br>
                캐릭터 프로필 페이지 링크를 한 번만 입력해주시면, 이 채팅방에서는 계속 기억해둘게요.
            </div>
            <div class="cd-field" style="margin-top:10px;">
                <input type="text" id="cd-charinfo-manual-input" placeholder="예: https://caveduck.io/ko/characters/xxxxxxxx-xxxx-...">
            </div>
            <button type="button" class="cd-btn cd-btn-save" id="cd-charinfo-manual-submit" style="width:100%; margin-top:8px;">이 링크로 불러오기</button>
        `;
        attachManualLinkFooterEvents(body, cacheKey);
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
        if (!submitBtn) return;

        submitBtn.addEventListener('click', () => {
            const val = input.value.trim();
            if (!val) return;
            if (cacheKey) GM_setValue(cacheKey, val);
            loadCharInfoContentWithUrl(val, body, cacheKey);
        });
    }

    // 실제 fetch 실행부. GM_xmlhttpRequest를 사용해 페이지 자체의 CORS/CSP 제약을 우회한다.
    // (일반 fetch()는 Tampermonkey의 격리된 실행 컨텍스트에서 같은 도메인이라도
    //  "Failed to fetch"로 막히는 경우가 있어 GM_xmlhttpRequest가 훨씬 안정적)
    async function loadCharInfoContentWithUrl(charUrl, body, cacheKey) {
        body.innerHTML = `<div class="cd-charinfo-loading">캐릭터 정보를 불러오는 중...</div>`;
        try {
            const res = await gmRequest(charUrl);
            if (res.status && (res.status < 200 || res.status >= 400)) {
                throw new Error('응답 코드 ' + res.status);
            }
            const doc = new DOMParser().parseFromString(res.responseText, 'text/html');
            const blocks = extractMarkdownBlocks(doc);
            if (blocks.length === 0) {
                body.innerHTML = `<div class="cd-charinfo-empty">이 링크에서 세계관/코멘트 정보를 찾지 못했습니다.</div>` + renderManualLinkFooter(cacheKey);
                attachManualLinkFooterEvents(body, cacheKey);
                return;
            }
            renderCharInfoTabs(body, blocks);

            // 성공했으므로 다음에도 재사용할 수 있도록 캐싱
            if (cacheKey) GM_setValue(cacheKey, charUrl);
        } catch (err) {
            body.innerHTML = `<div class="cd-charinfo-empty">불러오지 못했습니다. (${escapeHtml(err.message || String(err))})</div>` + renderManualLinkFooter(cacheKey);
            attachManualLinkFooterEvents(body, cacheKey);
        }
    }

    // ===================== 케이브덕 자체 숨김/차단 목록 동기화 =====================
    let syncInProgress = false;
    let autoSyncDialogSeen = false;

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // "차단·숨김 관리" 다이얼로그를 화면에서 탐색 (숨김/차단 탭 버튼이 함께 있는 role=dialog)
    function findCaveduckHiddenDialog() {
        const dialogs = document.querySelectorAll('[role="dialog"]');
        for (const d of dialogs) {
            const btnTexts = Array.from(d.querySelectorAll('button')).map(b => b.textContent.trim());
            if (btnTexts.includes('숨김') && btnTexts.includes('차단')) return d;
        }
        return null;
    }

    function collectUsernamesFromCurrentPage(dialog) {
        return Array.from(dialog.querySelectorAll('ul > li span.truncate.text-base.font-medium'))
            .map(el => el.textContent.trim())
            .filter(Boolean);
    }

    // 리스트(ul) 바로 다음 형제 요소에 있는 페이지네이션에서 "다음 페이지" 버튼(마지막 버튼)을 찾는다.
    // 마지막 페이지에서는 invisible 클래스가 붙어 비활성 상태가 됨.
    function getNextPageButton(dialog) {
        const list = dialog.querySelector('ul');
        const paginationRow = list ? list.nextElementSibling : null;
        if (!paginationRow) return null;
        const buttons = Array.from(paginationRow.querySelectorAll('button'));
        const nextBtn = buttons[buttons.length - 1];
        if (!nextBtn || nextBtn.classList.contains('invisible')) return null;
        return nextBtn;
    }

    async function collectFromAllPages(dialog, collectedSet) {
        let guard = 0;
        while (guard < 30) {
            guard++;
            collectUsernamesFromCurrentPage(dialog).forEach(u => collectedSet.add(u));
            const nextBtn = getNextPageButton(dialog);
            if (!nextBtn) break;
            nextBtn.click();
            await sleep(500);
        }
    }

    // manualTrigger=true면 버튼 클릭으로 인한 동기화(결과 메시지를 관리 패널에 표시),
    // false면 자동 감지에 의한 조용한 백그라운드 동기화.
    async function syncBlockedCreatorsFromDialog(manualTrigger) {
        const resultEl = document.getElementById('cd-sync-hidden-result');

        if (syncInProgress) return;

        const dialog = findCaveduckHiddenDialog();
        if (!dialog) {
            if (manualTrigger && resultEl) {
                resultEl.textContent = '⚠️ "차단·숨김 관리" 창이 열려있지 않습니다. 케이브덕 메뉴에서 먼저 열어주세요.';
            }
            return;
        }

        syncInProgress = true;
        if (manualTrigger && resultEl) resultEl.textContent = '동기화 중... (페이지를 자동으로 넘기며 목록을 확인합니다)';

        try {
            const collected = new Set();

            // 현재 활성 탭(숨김 또는 차단) 기준으로 전체 페이지 수집
            await collectFromAllPages(dialog, collected);

            // 반대 탭도 존재하면 전환해서 마저 수집한 뒤 원래 탭으로 복귀
            const tabButtons = Array.from(dialog.querySelectorAll('button')).filter(b => ['숨김', '차단'].includes(b.textContent.trim()));
            if (tabButtons.length === 2) {
                const originallyActiveIdx = tabButtons.findIndex(b => b.className.includes('border-primary'));
                const otherBtn = tabButtons[originallyActiveIdx === 0 ? 1 : 0];
                if (otherBtn) {
                    otherBtn.click();
                    await sleep(500);
                    await collectFromAllPages(dialog, collected);
                    // 원래 탭으로 복귀
                    if (originallyActiveIdx >= 0) {
                        tabButtons[originallyActiveIdx].click();
                        await sleep(300);
                    }
                }
            }

            // 기존 목록과 병합 (중복 제외)
            const existingList = config.blockedCreators.split(',').map(s => s.trim()).filter(Boolean);
            const existingSet = new Set(existingList.map(s => s.toLowerCase()));
            let addedCount = 0;

            collected.forEach(username => {
                if (!existingSet.has(username.toLowerCase())) {
                    existingList.push(username);
                    existingSet.add(username.toLowerCase());
                    addedCount++;
                }
            });

            config.blockedCreators = existingList.join(', ');
            GM_setValue(CONFIG_KEY, config);

            if (chipRenderers['blockedCreators']) chipRenderers['blockedCreators']();
            applyAll();

            if (resultEl) {
                resultEl.textContent = addedCount > 0
                    ? `✅ 총 ${collected.size}명 중 ${addedCount}명을 새로 추가했습니다.`
                    : `✅ 확인 완료 — 새로 추가할 제작자가 없습니다 (총 ${collected.size}명 모두 이미 등록됨).`;
            }
            if (manualTrigger) showFeedbackMessage(`케이브덕 숨김/차단 목록 동기화 완료 (+${addedCount}명)`);
        } catch (err) {
            if (resultEl) resultEl.textContent = '⚠️ 동기화 중 오류가 발생했습니다: ' + (err.message || String(err));
        } finally {
            syncInProgress = false;
        }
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
        const blockCreatorsList = config.blockedCreators.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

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
                const matchedCreators = blockCreatorsList.filter(name => creatorText.includes(name));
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

                // 케이브덕 "차단·숨김 관리" 창 자동 동기화 감지 (체크박스가 켜져 있을 때만)
                if (config.syncCaveduckHidden) {
                    const dialogOpen = !!findCaveduckHiddenDialog();
                    if (dialogOpen && !autoSyncDialogSeen) {
                        autoSyncDialogSeen = true;
                        syncBlockedCreatorsFromDialog(false);
                    } else if (!dialogOpen) {
                        autoSyncDialogSeen = false;
                    }
                }
            }, 300);

            if (updateTimeout) clearTimeout(updateTimeout);
            updateTimeout = setTimeout(applyAll, 250); // 0.25초 부하 억제
        });

        observer.observe(document.body, { childList: true, subtree: true });
    }

    function init() {
        createUI();
        setTimeout(() => {
            applyAll();
            refreshServerStatus();
            startObserver();
        }, 800);
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        init();
    } else {
        window.addEventListener('DOMContentLoaded', init);
    }
})();
