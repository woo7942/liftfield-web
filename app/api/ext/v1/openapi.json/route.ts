// GET /api/ext/v1/openapi.json — 공개 OpenAPI 3.1 문서 (인증 불필요 · 실제 키·회사 정보 0)
import { NextResponse } from 'next/server';
import { TOOL_SCOPES, ADMIN_SCOPE_KEYS, FIELD_SCOPES, PHASE1_TOOL_NAMES, PHASE2_TOOL_NAMES, ALL_TOOL_NAMES } from '@/lib/api-keys/scopes';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SERVER_URL = 'https://liftfield.co.kr';

const ID_PARAM_DESC: Record<string, string> = {
  'faults.update_status': '고장 접수 ID',
  'quotes.approve': '견적 ID',
  'defects.update_status': '검사 지적사항 행 ID (safety_inspections.id)',
  'previews.commit': '미리보기 ID (dry_run 응답의 preview.id · 1회용 · TTL 10분)',
  'audit.undo': '되돌릴 감사 로그 ID (GET /audit 의 logs[].id)',
  'docs.get': '문서 ID (GET /docs 의 docs[].id)',
  'docs.update': '문서 ID (GET /docs 의 docs[].id)',
};

function op(toolName: string, extra?: Record<string, unknown>) {
  const t = TOOL_SCOPES[toolName];
  const { responses: extraResponses, ...rest } = extra || {};
  const params: any[] = [];
  if (t.path.includes('{siteId}')) params.push({ name: 'siteId', in: 'path', required: true, schema: { type: 'string' }, description: '현장 ID' });
  if (t.path.includes('{elevatorId}')) params.push({ name: 'elevatorId', in: 'path', required: true, schema: { type: 'string' }, description: '호기 ID' });
  if (t.path.includes('{id}')) params.push({ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: ID_PARAM_DESC[t.name] || '대상 ID' });
  if (t.path.includes('{logId}')) params.push({ name: 'logId', in: 'path', required: true, schema: { type: 'string' }, description: ID_PARAM_DESC['audit.undo'] });
  const scopeLabel = t.scope ? `필요 Scope: ${t.scope}` : '별도 Scope 없음(이 키의 기록만 · 원래 도구 Scope 는 커밋 시 재확인)';
  const responses: Record<string, unknown> = {
    '200': {
      description: t.write ? '성공(일부 쓰기 도구는 201 · dry_run=true 는 200 + preview)' : '성공',
      content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
    },
    '401': { description: '키 없음·불일치·회수·만료', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    '403': { description: '구독 비활성·Scope 없음·현장 키 관리자 도구 차단', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    '404': { description: '대상 없음(타 회사·타 팀 포함)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    '409': { description: '충돌(이미 확정·만료·되돌릴 수 없음)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    '422': { description: '값 검증 실패 · 후보 2곳 이상', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    '429': { description: '레이트리밋 초과(Retry-After 헤더)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    ...(extraResponses as Record<string, unknown> | undefined),
  };
  return {
    operationId: t.name.replace(/\./g, '_'),
    summary: t.description,
    description: `도구 이름: ${t.name} · ${scopeLabel} · ${t.fieldAllowed ? '현장 키 허용(본인 팀 범위)' : '관리자 키 전용'} · DB 쓰기: ${t.write ? '있음' : '없음'}${t.dryRun ? ' · body dry_run=true 로 미리보기(쓰기 0)' : ''}${t.undoable ? ' · 되돌리기 가능(snapshot_before)' : ''}`,
    tags: [t.scope ? t.scope.split(':')[0] : 'meta'],
    security: [{ bearerKey: [] }],
    ...(params.length ? { parameters: params } : {}),
    ...rest,
    responses,
  };
}

const DRY_RUN_PROP = { dry_run: { type: 'boolean', default: false, description: 'true 면 DB 쓰기 없이 계획만 반환(200 · preview.id → POST /previews/{id}/commit 으로 10분 안에 확정 · 1회용)' } };
const jsonBody = (required: string[], properties: Record<string, unknown>, extraProps: Record<string, unknown> = {}) => ({
  requestBody: {
    required: true,
    content: { 'application/json': { schema: { type: 'object', required, properties: { ...properties, ...extraProps } } } },
  },
});

export async function GET() {
  const paths: Record<string, Record<string, unknown>> = {};
  const add = (method: string, path: string, spec: unknown) => {
    if (!paths[path]) paths[path] = {};
    paths[path][method] = spec;
  };

  // me
  add('get', '/api/ext/v1/me', {
    operationId: 'me',
    summary: '이 API 키의 정보(종류·마스킹·소유자/팀·Scope·한도·접근 상태)',
    tags: ['me'],
    security: [{ bearerKey: [] }],
    responses: { '200': { description: '성공', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } } },
  });

  // ── Phase 1 ────────────────────────────────────────────────
  add('get', '/api/ext/v1/sites', op('sites.search', {
    parameters: [
      { name: 'q', in: 'query', required: false, schema: { type: 'string', maxLength: 60 }, description: '현장명·주소 검색어 (ilike)' },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
    ],
    responses: {
      '200': {
        description: '성공 — count · query · sites[] (각 현장에 현관 비밀번호 access_code 포함 · 등록되지 않은 현장은 null)',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                count: { type: 'integer' },
                query: { type: ['string', 'null'] },
                sites: { type: 'array', items: { $ref: '#/components/schemas/Site' } },
              },
            },
          },
        },
      },
    },
  }));
  add('get', '/api/ext/v1/sites/{siteId}', op('sites.get', {
    responses: {
      '200': {
        description: '성공 — site(현관 비밀번호 access_code 포함) · elevators[] · recent_faults[]',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                site: { $ref: '#/components/schemas/Site' },
                elevators: { type: 'array', items: { type: 'object' } },
                recent_faults: { type: 'array', items: { type: 'object' } },
              },
            },
          },
        },
      },
    },
  }));
  add('patch', '/api/ext/v1/sites/{siteId}/memo', op('sites.update_memo', {
    ...jsonBody(['memo'], { memo: { type: 'string', maxLength: 1000, description: '현장 메모·특이사항 (빈 문자열이면 비움)' } }, DRY_RUN_PROP),
  }));
  add('get', '/api/ext/v1/units/{elevatorId}', op('units.get'));
  add('post', '/api/ext/v1/faults/parse', op('faults.parse', {
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object', required: ['text'],
            properties: { text: { type: 'string', maxLength: 500, description: '예: "도어 안닫힘 912동 2호기 대원효성 957-9172"' } },
          },
        },
      },
    },
  }));
  add('get', '/api/ext/v1/faults', op('faults.list', {
    parameters: [
      { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['접수대기', '접수', '처리중', '완료'] } },
      { name: 'from', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD 또는 ISO 시각 (이상)' },
      { name: 'to', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD 또는 ISO 시각 (이하)' },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
    ],
  }));
  add('post', '/api/ext/v1/faults', op('faults.create', jsonBody(['site_id', 'hogi_no', 'content'], {
    site_id: { type: 'string' },
    hogi_no: { type: 'string', maxLength: 50, description: '예: 1호기' },
    content: { type: 'string', maxLength: 500 },
    reporter_phone: { type: 'string', maxLength: 30 },
    elevator_no: { type: 'string', maxLength: 50 },
    equip_type: { type: 'string', maxLength: 30 },
    extra: { type: 'string', maxLength: 500 },
  }, DRY_RUN_PROP)));
  add('patch', '/api/ext/v1/faults/{id}', op('faults.update_status', jsonBody(['status'], {
    status: { type: 'string', enum: ['접수', '처리중', '완료'] },
    fault_cause: { type: 'string', maxLength: 500 },
    fault_action: { type: 'string', maxLength: 500 },
    fault_note: { type: 'string', maxLength: 500 },
  }, DRY_RUN_PROP)));
  add('get', '/api/ext/v1/inspections/pending', op('inspections.pending_list', {
    parameters: [
      { name: 'year', in: 'query', required: false, schema: { type: 'integer', minimum: 2000, maximum: 2100 }, description: '기본값 KST 이번 달의 연' },
      { name: 'month', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 12 }, description: '기본값 KST 이번 달' },
    ],
  }));
  add('post', '/api/ext/v1/inspections/complete', op('inspections.complete', jsonBody(['site_id'], {
    site_id: { type: 'string' },
    elevator_id: { type: 'string' },
    hogi_no: { type: 'string', description: '호기명 또는 등록번호(예: 1호기)' },
    unit_no: { type: 'integer', description: '승강기 미등록 현장의 순번' },
    year: { type: 'integer' }, month: { type: 'integer' },
    inspection_date: { type: 'string', description: 'YYYY-MM-DD (기본 오늘 KST)' },
    note: { type: 'string', maxLength: 500 },
  }, DRY_RUN_PROP)));
  add('post', '/api/ext/v1/materials', op('materials.request', jsonBody(['site_id', 'material_name', 'quantity'], {
    site_id: { type: 'string' },
    material_name: { type: 'string', maxLength: 100 },
    quantity: { type: 'integer', minimum: 1, maximum: 9999 },
    hogi_no: { type: 'string' }, part_number: { type: 'string' }, spec: { type: 'string' },
    unit: { type: 'string', default: 'EA' }, reason: { type: 'string' },
  }, DRY_RUN_PROP)));
  add('get', '/api/ext/v1/summary/morning', op('summary.morning_briefing'));

  // ── Phase 2 ────────────────────────────────────────────────
  add('get', '/api/ext/v1/schedules', op('exams.list', {
    parameters: [
      { name: 'from', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD (기본 오늘 KST)' },
      { name: 'to', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD (기본 from+30일)' },
      { name: 'kind', in: 'query', required: false, schema: { type: 'string', enum: ['inspection', 'exam', 'work', 'etc'] } },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 100 } },
    ],
  }));
  add('post', '/api/ext/v1/schedules', op('schedules.upsert', jsonBody(['title', 'start_date'], {
    id: { type: 'string', description: '있으면 변경(되돌리기 가능) · 없으면 등록' },
    kind: { type: 'string', enum: ['inspection', 'exam', 'work', 'etc'], default: 'inspection' },
    title: { type: 'string', maxLength: 120 },
    start_date: { type: 'string', description: 'YYYY-MM-DD' },
    end_date: { type: 'string', description: 'YYYY-MM-DD (기본 start_date)' },
    all_day: { type: 'boolean' },
    start_time: { type: 'string', description: 'HH:MM' },
    end_time: { type: 'string', description: 'HH:MM' },
    site_id: { type: 'string' }, site_name: { type: 'string' }, team: { type: 'string' },
    elevator_id: { type: 'string' }, assignee: { type: 'string' }, memo: { type: 'string', maxLength: 500 },
    repeat_rule: { type: 'string', default: 'none' }, repeat_until: { type: 'string', description: 'YYYY-MM-DD' },
  }, DRY_RUN_PROP)));
  add('get', '/api/ext/v1/defects', op('defects.list', {
    parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }],
  }));
  add('patch', '/api/ext/v1/defects/{id}', op('defects.update_status', jsonBody([], {
    item_index: { type: 'integer', minimum: 0, description: '지적 항목 순번(0부터)' },
    done: { type: 'boolean', description: '조치 완료 체크' },
    note: { type: 'string', maxLength: 500 },
    status: { type: 'string', enum: ['미대응', '대응중', '완료'] },
  }, DRY_RUN_PROP)));
  add('get', '/api/ext/v1/quotes', op('quotes.list', {
    parameters: [
      { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['승인대기', '승인', '반려'] } },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
    ],
  }));
  add('post', '/api/ext/v1/quotes', op('quotes.create_draft', jsonBody(['site_id', 'title', 'items'], {
    site_id: { type: 'string' },
    title: { type: 'string', maxLength: 120 },
    items: { type: 'array', maxItems: 100, items: { type: 'object', description: '예: {name, spec, qty, unit_price, amount}' } },
    amount: { type: 'number', minimum: 0, description: '생략 시 각 품목 amount 또는 qty×unit_price 합' },
  }, DRY_RUN_PROP)));
  add('post', '/api/ext/v1/quotes/{id}/approve', op('quotes.approve', jsonBody([], {}, DRY_RUN_PROP)));
  add('get', '/api/ext/v1/materials', op('materials.list', {
    parameters: [
      { name: 'status', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'site_id', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
    ],
  }));
  add('get', '/api/ext/v1/leave', op('leave.list', {
    parameters: [
      { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['pending', 'approved', 'rejected'] } },
      { name: 'year', in: 'query', required: false, schema: { type: 'string', description: 'YYYY' } },
      { name: 'user_id', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
    ],
  }));
  add('post', '/api/ext/v1/leave', op('leave.request', jsonBody(['type', 'start_date'], {
    type: { type: 'string', enum: ['연차', '반차', '휴가', '병가', '경조사', '기타'] },
    start_date: { type: 'string', description: 'YYYY-MM-DD' },
    end_date: { type: 'string', description: 'YYYY-MM-DD (기본 start_date · 반차는 하루만)' },
    reason: { type: 'string', maxLength: 300 },
    user_id: { type: 'string', description: '대상 사용자 id (생략 시 키 소유자 본인 · 같은 회사 활성 사용자만)' },
  }, DRY_RUN_PROP)));
  add('get', '/api/ext/v1/summary/weekly', op('summary.weekly_overview'));
  add('post', '/api/ext/v1/previews/{id}/commit', op('previews.commit'));
  add('get', '/api/ext/v1/audit', op('audit.list', {
    parameters: [
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
      { name: 'action', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'target_type', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'target_id', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'undoable', in: 'query', required: false, schema: { type: 'boolean' } },
      { name: 'dry_run', in: 'query', required: false, schema: { type: 'boolean' } },
    ],
  }));
  add('post', '/api/ext/v1/audit/{logId}/undo', op('audit.undo'));

  // ── Phase 3 (96단계) — 각종서류 3종 ──────────────────────────────
  add('get', '/api/ext/v1/docs', op('docs.list', {
    parameters: [
      { name: 'type', in: 'query', required: false, schema: { type: 'string', enum: ['photo', 'report', 'opinion'] }, description: 'photo = 자재교체 사진철 · report = 고장처리 보고서 · opinion = 부품 교체 소견서' },
      { name: 'site_id', in: 'query', required: false, schema: { type: 'string' } },
      { name: 'q', in: 'query', required: false, schema: { type: 'string', maxLength: 60 }, description: '현장명·제목·부품·요약 검색어(ilike)' },
      { name: 'from', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD (문서 날짜 이상)' },
      { name: 'to', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD (문서 날짜 이하)' },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
    ],
  }));
  add('get', '/api/ext/v1/docs/{id}', op('docs.get'));
  add('post', '/api/ext/v1/docs', op('docs.create', jsonBody(['doc_type'], {
    doc_type: { type: 'string', enum: ['photo', 'report', 'opinion'], description: 'photo = 자재교체 사진철 · report = 고장처리 보고서 · opinion = 부품 교체 소견서' },
    title: { type: 'string', maxLength: 200, description: '생략 시 자동 제목(현장·동·호기·자재/부품)' },
    site_id: { type: 'string', description: '같은 회사(+현장 키는 본인 팀) 현장 id (선택)' },
    site_name: { type: 'string', maxLength: 120 },
    dong: { type: 'string', maxLength: 20 }, ho: { type: 'string', maxLength: 20 },
    part: { type: 'string', maxLength: 100, description: '교체 자재·부품명' },
    part_id: { type: 'string', maxLength: 60, description: '소견서 부품 id (opinion)' },
    doc_date: { type: 'string', description: 'YYYY-MM-DD (생략 시 오늘 KST)' },
    summary: { type: 'string', maxLength: 1000, description: '생략 시 본문에서 자동 요약' },
    team_name: { type: 'string', maxLength: 60, description: '관리자 키만 — 팀 지정(현장 키는 본인 팀 고정)' },
    data: {
      type: 'object', description: '본문 글 필드: reason(교체 사유) · receivedAt·doneAt·symptom·cause·action·parts·checker(보고서) · note·partEn·partKind·partSec·cycle·evalData(소견서) · author·authorTitle·company. 사진(base64)은 받지 않습니다.',
      properties: {
        author: { type: 'string', maxLength: 60 }, authorTitle: { type: 'string', maxLength: 60 }, company: { type: 'string', maxLength: 120 },
        reason: { type: 'string', maxLength: 1000 }, receivedAt: { type: 'string', maxLength: 40 }, doneAt: { type: 'string', maxLength: 40 },
        symptom: { type: 'string', maxLength: 2000 }, cause: { type: 'string', maxLength: 2000 }, action: { type: 'string', maxLength: 3000 },
        parts: { type: 'string', maxLength: 1000 }, checker: { type: 'string', maxLength: 60 },
        note: { type: 'string', maxLength: 4000 }, partEn: { type: 'string', maxLength: 120 }, partKind: { type: 'string', maxLength: 4 },
        partSec: { type: 'string', maxLength: 40 }, cycle: { type: 'string', maxLength: 40 }, evalData: { type: 'object', description: '소견서 판정 데이터(8KB 이하)' },
      },
    },
  }, DRY_RUN_PROP)));
  add('patch', '/api/ext/v1/docs/{id}', op('docs.update', jsonBody([], {
    title: { type: 'string', maxLength: 200 },
    site_id: { type: 'string', description: '빈 문자열이면 현장 연결 해제' }, site_name: { type: 'string', maxLength: 120 },
    dong: { type: 'string', maxLength: 20 }, ho: { type: 'string', maxLength: 20 },
    part: { type: 'string', maxLength: 100 }, part_id: { type: 'string', maxLength: 60 },
    doc_date: { type: 'string', description: 'YYYY-MM-DD · 빈 문자열이면 날짜 없음' },
    summary: { type: 'string', maxLength: 1000 },
    data: { type: 'object', description: '보낸 키만 바뀝니다(문자열 maxLength 는 docs.create 와 동일 · null/빈 문자열이면 비움). 사진 경로는 바꿀 수 없습니다.' },
  }, DRY_RUN_PROP)));

  // ── Phase 3 — MCP 어댑터 · Webhook 테스트 ──────────────────────
  add('post', '/api/ext/v1/mcp', {
    operationId: 'mcp',
    summary: 'MCP Streamable HTTP 어댑터 (JSON-RPC 2.0 · initialize · ping · tools/list · tools/call)',
    description:
      'AI 클라이언트(ChatGPT·Claude·Cursor 등)가 MCP 로 같은 도구를 호출하는 진입점이에요. ' +
      'Authorization: Bearer <API 키> 로 인증하고 POST 본문에 JSON-RPC 2.0 메시지 하나를 보내요. ' +
      `tools/list 의 도구 이름은 REST 와 1:1(faults.create · sites.search · docs.list 등 · ${ALL_TOOL_NAMES.length}개)이고, tools/call 은 REST 와 완전히 같은 Scope·현장 키 격리·구독 readonly·레이트리밋·감사 로그·dry_run 미리보기(previews.commit)를 그대로 적용받아요. ` +
      '응답은 application/json 이며 result.content[0].text 에 REST 응답 JSON 이 들어 있어요(GET/POST SSE 스트림은 제공하지 않아 GET 은 405).',
    tags: ['meta'],
    security: [{ bearerKey: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['jsonrpc', 'method'],
            properties: {
              jsonrpc: { type: 'string', const: '2.0' },
              id: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] },
              method: { type: 'string', enum: ['initialize', 'ping', 'tools/list', 'tools/call', 'notifications/initialized'] },
              params: { type: 'object', additionalProperties: true },
            },
          },
          examples: {
            initialize: { value: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'example', version: '1.0.0' } } } },
            toolsList: { value: { jsonrpc: '2.0', id: 2, method: 'tools/list' } },
            toolsCall: { value: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'faults.list', arguments: { limit: 5 } } } },
          },
        },
      },
    },
    responses: {
      '200': { description: 'JSON-RPC 2.0 응답({jsonrpc,id,result}) · 본문 최대 32KB', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
      '400': { description: 'JSON-RPC 형식 오류(-32600 · -32700)', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
      '401': { description: '키 없음·불일치·회수·만료(JSON-RPC error data.code)', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
      '403': { description: '구독 비활성·Scope 없음·현장 키 관리자 도구', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
      '404': { description: '도구 이름 또는 대상 없음', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
      '429': { description: '레이트리밋 초과(Retry-After 헤더)', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
    },
  });
  add('post', '/api/ext/v1/webhooks/test', {
    operationId: 'webhooks_test',
    summary: '관리자 키로 회사 Webhook 테스트 발송 (webhook.test 이벤트)',
    description:
      '등록된 Webhook 엔드포인트(기본: 가장 최근 1개 · body.endpoint_id 로 지정 가능)로 webhook.test 이벤트를 보내요. ' +
      '관리자 키 전용(현장 키 403 field_key_admin_scope) · 구독·체험 만료 시 403 subscription_inactive_readonly. ' +
      '서명 헤더 X-LiftField-Signature: t=<unix>,v1=<hmac_sha256(secret, "${t}.${rawBody}")> (5분 창). 실패하면 재시도 큐에 기록(1/5/30분 · 최대 4회 시도).',
    tags: ['meta'],
    security: [{ bearerKey: [] }],
    requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { endpoint_id: { type: 'string', description: 'Webhook 엔드포인트 id (생략 시 가장 최근 등록 1개)' } } } } } },
    responses: {
      '200': { description: '발송 시도 결과 { ok, endpoint:{id,url}, delivery:{id,event,status,attempts,response_status,next_retry_at,last_error} }', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
      '401': { description: '키 없음·불일치·회수·만료', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '403': { description: '관리자 키 전용 · 구독 비활성', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '404': { description: 'Webhook 엔드포인트 없음', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    },
  });

  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'LiftField External API',
      version: '3.0.0-phase3',
      description:
        'LiftField 승강기 현장 관리 외부 REST API (AI 플랫폼 비종속 · HTTP Bearer 키). ' +
        `Phase 1 도구 ${PHASE1_TOOL_NAMES.length}개 + Phase 2 도구 ${PHASE2_TOOL_NAMES.length}개 + Phase 3 각종서류 도구 ${ALL_TOOL_NAMES.length - PHASE1_TOOL_NAMES.length - PHASE2_TOOL_NAMES.length}개 + /me + /openapi.json. ` +
        `Phase 3: MCP 어댑터 POST /api/ext/v1/mcp (Streamable HTTP · JSON-RPC 2.0 · initialize · ping · tools/list · tools/call — REST 와 1:1 인 같은 ${ALL_TOOL_NAMES.length}개 도구) · Webhook 테스트 POST /api/ext/v1/webhooks/test (이벤트 5종: fault.created · fault.status_changed · inspection.completed · material.requested · quote.approved · HMAC-SHA256 X-LiftField-Signature). ` +
        '각종서류 3종(자재교체 사진철 photo · 고장처리 보고서 report · 부품 교체 소견서 opinion): GET /docs · GET /docs/{id} (docs:read) · POST /docs · PATCH /docs/{id} (docs:write · dry_run 미리보기 · docs.update 되돌리기 가능 · 삭제 도구 없음). 텍스트·메타만 저장하고 사진 원본은 받지 않습니다. ' +
        `관리자 키(lf_adm_…)는 회사 전체, 현장 키(lf_fld_…)는 본인 팀 데이터만 접근합니다(고정 ${FIELD_SCOPES.length} Scope · 타 회사·타 팀 대상은 404). ` +
        '구독·체험이 만료되면 키는 보존되고 읽기 도구만 허용되며 쓰기 도구는 403 subscription_inactive_readonly 로 차단됩니다. ' +
        '모든 쓰기 도구는 body dry_run=true 로 미리보기(DB 쓰기 0 · api_previews 10분 TTL · 1회용)를 만든 뒤 POST /previews/{id}/commit 으로 확정할 수 있고, ' +
        '되돌릴 수 있는 작업은 GET /audit 에서 확인 후 POST /audit/{logId}/undo 로 snapshot_before 를 복원합니다(그 뒤 변경이 있으면 409). ' +
        '현장 조회(GET /sites · /sites/{siteId}) 응답에는 현관 비밀번호(access_code)가 포함됩니다 — 같은 회사 키만, 현장 키(lf_fld_…)는 본인 팀 현장만. ' +
        '영구 삭제(delete:permanent) 도구는 없습니다.',
    },
    servers: [{ url: SERVER_URL, description: 'LiftField 운영 서버' }],
    security: [{ bearerKey: [] }],
    tags: [
      { name: 'me', description: '키 정보' },
      { name: 'sites', description: '현장' },
      { name: 'units', description: '호기' },
      { name: 'faults', description: '고장' },
      { name: 'inspections', description: '점검' },
      { name: 'exams', description: '검사일정·지적사항' },
      { name: 'quotes', description: '견적' },
      { name: 'materials', description: '자재' },
      { name: 'leave', description: '연차·휴가' },
      { name: 'summary', description: '요약' },
      { name: 'docs', description: '각종서류 3종(자재교체 사진철·고장처리 보고서·부품 교체 소견서)' },
      { name: 'meta', description: '미리보기 확정 · 감사 이력 · 되돌리기' },
    ],
    components: {
      securitySchemes: {
        bearerKey: { type: 'http', scheme: 'bearer', bearerFormat: 'lf_adm_<32hex> | lf_fld_<32hex>', description: '발급 응답에서 1회만 표시되는 API 키' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} } } },
        },
        Site: {
          type: 'object',
          description: '현장 요약(sites.search 의 sites[] · sites.get 의 site). access_code 는 현관 비밀번호 — 같은 회사, 현장 키는 본인 팀 현장만 내려갑니다.',
          properties: {
            id: { type: 'string' },
            name: { type: 'string', description: '표시용 현장명' },
            site_name: { type: 'string' },
            address: { type: 'string' },
            team: { type: 'string' },
            elevator_count: { type: ['integer', 'null'] },
            phone: { type: ['string', 'null'] },
            contract_type: { type: ['string', 'null'] },
            access_code: { type: ['string', 'null'], description: '현관 비밀번호(출입문 비밀번호) · 등록되지 않았거나 빈 값이면 null' },
          },
        },
        ScopeCatalog: {
          type: 'object',
          description: `관리자 키 Scope(delete:permanent 는 잠금 고정) · 현장 키 고정 Scope ${FIELD_SCOPES.length}종`,
          properties: { admin_scopes: { type: 'array', items: { type: 'string' }, example: ADMIN_SCOPE_KEYS }, field_scopes: { type: 'array', items: { type: 'string' }, example: FIELD_SCOPES } },
        },
        DryRunPreview: {
          type: 'object',
          description: 'dry_run=true 응답: { dry_run:true, wrote:false, preview:{id,tool,expires_at,expires_in_seconds:600,commit_method,commit_endpoint}, planned:{tool,target,before,after} }',
          properties: { dry_run: { type: 'boolean' }, wrote: { type: 'boolean' }, preview: { type: 'object' }, planned: { type: 'object' } },
        },
      },
    },
    paths,
    'x-liftfield-tools': ALL_TOOL_NAMES.map((n) => ({
      name: n,
      method: TOOL_SCOPES[n].method,
      path: `/api/ext/v1${TOOL_SCOPES[n].path}`,
      scope: TOOL_SCOPES[n].scope || null,
      phase: TOOL_SCOPES[n].phase,
      write: TOOL_SCOPES[n].write,
      field_allowed: TOOL_SCOPES[n].fieldAllowed,
      dry_run: TOOL_SCOPES[n].dryRun === true,
      undoable: TOOL_SCOPES[n].undoable === true,
    })),
    'x-liftfield-rate-limits': { admin: { per_minute: 120, per_day: 20000 }, field: { per_minute: 30, per_day: 1000 } },
    'x-liftfield-mcp': {
      endpoint: '/api/ext/v1/mcp',
      method: 'POST',
      transport: 'streamable-http',
      protocol: 'json-rpc-2.0',
      auth: 'Authorization: Bearer lf_adm_… | lf_fld_… (REST 와 같은 키)',
      methods: ['initialize', 'ping', 'tools/list', 'tools/call'],
      notifications: ['notifications/initialized'],
      tools: ALL_TOOL_NAMES.length,
      protocol_versions: ['2025-06-18', '2025-03-26', '2024-11-05'],
    },
    'x-liftfield-webhooks': {
      events: ['fault.created', 'fault.status_changed', 'inspection.completed', 'material.requested', 'quote.approved'],
      test_endpoint: '/api/ext/v1/webhooks/test',
      signature_header: 'X-LiftField-Signature: t=<unix>,v1=<hmac_sha256(secret, `${t}.${rawBody}`)>',
      signature_tolerance_seconds: 300,
      retries: { max_attempts: 4, delays_seconds: [60, 300, 1800] },
    },
  };

  return NextResponse.json(spec, { status: 200, headers: { ...NO_STORE_HEADERS, 'Access-Control-Allow-Origin': '*' } });
}
