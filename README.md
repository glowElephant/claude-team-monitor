# Claude Team Monitor

Claude Code의 팀 세션을 실시간으로 모니터링하는 터미널 대시보드 도구입니다.


## 스크린샷

![터미널 대시보드](screenshots/terminal-dashboard.png)
> 팀 정보 · 멤버 상태 · 태스크 추적 · 활동 로그 실시간 표시

---

## 개요

Claude Code에서 `TeamCreate`로 생성된 팀의 멤버, 태스크, 메시지 활동을 터미널에서 실시간으로 확인할 수 있습니다. 상단 패널에 팀 상태를, 하단 스크롤 영역에 활동 로그를 표시하는 분할 화면 구조를 사용합니다.

## 주요 기능

- **팀 자동 감지**: `~/.claude/teams/` 디렉토리를 감시하여 새 팀이 생성되면 자동으로 모니터링 시작
- **멤버 상태 표시**: 각 멤버의 현재 작업(in_progress 태스크) 또는 대기 상태를 실시간 표시
- **태스크 추적**: 전체 태스크 목록과 진행률(`[완료/전체]`), 차단 관계(blockedBy) 표시
- **활동 로그**: 태스크 상태 변경, 멤버 참가, 메시지 송수신을 시간순으로 기록
- **CJK 지원**: 한글/중국어/일본어 등 전각 문자의 터미널 폭을 정확히 계산
- **NO_COLOR 지원**: `NO_COLOR` 환경변수 또는 `TERM=dumb` 환경에서 색상 없이 동작

## 설치

```bash
git clone https://github.com/glowElephant/claude-team-monitor.git
cd claude-team-monitor
```

별도의 의존성 설치가 필요 없습니다. Node.js 내장 모듈(`fs`, `path`, `os`)만 사용합니다.

## 요구사항

- Node.js (v14 이상 권장)
- Claude Code 팀 기능 사용 환경 (`~/.claude/teams/` 디렉토리)

## 사용법

### 자동 감지 모드

```bash
node team-monitor.js
```

`~/.claude/teams/`에서 가장 최근 팀을 자동으로 감지하여 모니터링합니다. 팀이 없으면 대기 화면을 표시하며, 새 팀이 생성되면 자동 전환됩니다.

### 특정 팀 지정

```bash
node team-monitor.js <팀이름>
```

지정한 팀이 존재하면 즉시 모니터링을 시작하고, 아직 없으면 해당 팀이 생성될 때까지 대기합니다.

### 종료

`Ctrl+C`로 종료합니다.

## 화면 구성

```
╔════════════════════════════════════════╗
║ Team Monitor: my-team                  ║
║ Created: 2026-02-24 13:00              ║
╚════════════════════════════════════════╝

👥 Members (3)
  ● team-lead      🔄 태스크 배분 중
  ● researcher      ○ 대기 중
  ● writer         🔄 README 초안 작성 중

📋 Tasks [1/4]
  #1 ⏳ 프로젝트 구조 분석       (unassigned)
  #2 ⏳ 코드 품질 리뷰           (unassigned)
  #3 🔄 README 초안 작성         [writer]
  #4 ⏳ 테스트 시나리오 정리      (unassigned)

💬 Activity Log (5)
  [13:01] 팀 "my-team" 모니터링 시작
  [13:02] + 멤버 writer 참가
  [13:03] ⏳ 새 태스크 #3 README 초안 작성
  [13:03] 🔄 #3 README 초안 작성 ← writer
```

## 데이터 소스

이 도구는 Claude Code가 생성하는 파일 구조를 읽기 전용으로 참조합니다.

| 경로 | 내용 |
|------|------|
| `~/.claude/teams/<팀>/config.json` | 팀 설정 및 멤버 목록 |
| `~/.claude/tasks/<팀>/*.json` | 태스크 상태 |
| `~/.claude/teams/<팀>/inboxes/*.json` | 멤버 간 메시지 |

## 설정값

| 상수 | 기본값 | 설명 |
|------|--------|------|
| `POLL_INTERVAL` | 1500ms | 모니터링 모드의 폴링 주기 |
| `DETECT_INTERVAL` | 3000ms | 팀 감지 모드의 폴링 주기 |
| `MAX_LOG` | 500 | 활동 로그 최대 보관 수 |

## 라이선스

MIT
