// GET /api/ext/v1/openapi.json — 공개 OpenAPI 3.1 문서 (인증 불필요 · 실제 키·회사 정보 0)
import { NextResponse } from 'next/server';
import { TOOL_SCOPES, ADMIN_SCOPE_KEYS, FIELD_SCOPES, PHASE1_TOOL_NAMES } from '@/lib/api-keys/scopes';
import { NO_STORE_HEADERS } from '@/lib/api-keys/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SERVER_URL = 'https://liftfield.co.kr';

function op(toolName: string, extra?: Record<string, unknown>) {
  const t = TOOL_SCOPES[toolName];
  const params: any[] = [];
  if (t.path.includes('{siteId}')) params.push({ name: 'siteId', in: 'path', required: true, schema: { type: 'string' }, description: '현장 ID' });
  if (t.path.includes('{elevatorId}')) params.push({ name: 'elevatorId', in: 'path', required: true, schema: { type: 'string' }, description: '호기 ID' });
  if (t.path.includes('{id}')) params.push({ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '고장 접수 ID' });
  return {
    operationId: t.name.replace(/\./g, '_'),
    summary: t.description,
    description: `도구 이름: ${t.name} · 필요 Scope: ${t.scope} · ${t.fieldAllowed ? '현장 키 허용(본인 팀 범위)' : '관리자 키 전용'} · DB 쓰기: ${t.write ? '있음' : '없음'}`,
    tags: [t.scope.split(':')[0]],
    security: [{ bearerKey: [] }],
    ...(params.length ? { parameters: params } : {}),
    ...(extra || {}),
    responses: {
      '200': {
        description: t.write ? '성공(일부 쓰기 도구는 201)' : '성공',
        content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
      },
      '401': { description: '키 없음·불일치·회수·만료', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '403': { description: '구독 비활성·Scope 없음·현장 키 관리자 도구 차단', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '404': { description: '대상 없음(타 회사·타 팀 포함)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '422': { description: '값 검증 실패 · 후보 2곳 이상', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      '429': { description: '레이트리밋 초과(Retry-After 헤더)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    },
  };
}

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

  // sites.search
  add('get', '/api/ext/v1/sites', op('sites.search', {
    parameters: [
      { name: 'q', in: 'query', required: false, schema: { type: 'string', maxLength: 60 }, description: '현장명·주소 검색어 (ilike)' },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
    ],
  }));
  // sites.get
  add('get', '/api/ext/v1/sites/{siteId}', op('sites.get'));
  // units.get
  add('get', '/api/ext/v1/units/{elevatorId}', op('units.get'));
  // faults.parse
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
  // faults.list / faults.create
  add('get', '/api/ext/v1/faults', op('faults.list', {
    parameters: [
      { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['접수대기', '접수', '처리중', '완료'] } },
      { name: 'from', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD 또는 ISO 시각 (이상)' },
      { name: 'to', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD 또는 ISO 시각 (이하)' },
      { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
    ],
  }));
  add('post', '/api/ext/v1/faults', op('faults.create', {
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object', required: ['site_id', 'hogi_no', 'content'],
            properties: {
              site_id: { type: 'string' },
              hogi_no: { type: 'string', maxLength: 50, description: '예: 1호기' },
              content: { type: 'string', maxLength: 500 },
              reporter_phone: { type: 'string', maxLength: 30 },
              elevator_no: { type: 'string', maxLength: 50 },
              equip_type: { type: 'string', maxLength: 30 },
              extra: { type: 'string', maxLength: 500 },
            },
          },
        },
      },
    },
  }));
  // faults.update_status
  add('patch', '/api/ext/v1/faults/{id}', op('faults.update_status', {
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object', required: ['status'],
            properties: {
              status: { type: 'string', enum: ['접수', '처리중', '완료'] },
              fault_cause: { type: 'string', maxLength: 500 },
              fault_action: { type: 'string', maxLength: 500 },
              fault_note: { type: 'string', maxLength: 500 },
            },
          },
        },
      },
    },
  }));
  // inspections.pending
  add('get', '/api/ext/v1/inspections/pending', op('inspections.pending_list', {
    parameters: [
      { name: 'year', in: 'query', required: false, schema: { type: 'integer', minimum: 2000, maximum: 2100 }, description: '기본값 KST 이번 달의 연' },
      { name: 'month', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 12 }, description: '기본값 KST 이번 달' },
    ],
  }));
  // inspections.complete
  add('post', '/api/ext/v1/inspections/complete', op('inspections.complete', {
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object', required: ['site_id'],
            properties: {
              site_id: { type: 'string' },
              elevator_id: { type: 'string' },
              hogi_no: { type: 'string', description: '호기명 또는 등록번호(예: 1호기)' },
              unit_no: { type: 'integer', description: '승강기 미등록 현장의 순번' },
              year: { type: 'integer' }, month: { type: 'integer' },
              inspection_date: { type: 'string', description: 'YYYY-MM-DD (기본 오늘 KST)' },
              note: { type: 'string', maxLength: 500 },
            },
          },
        },
      },
    },
  }));
  // materials
  add('post', '/api/ext/v1/materials', op('materials.request', {
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object', required: ['site_id', 'material_name', 'quantity'],
            properties: {
              site_id: { type: 'string' },
              material_name: { type: 'string', maxLength: 100 },
              quantity: { type: 'integer', minimum: 1, maximum: 9999 },
              hogi_no: { type: 'string' }, part_number: { type: 'string' }, spec: { type: 'string' },
              unit: { type: 'string', default: 'EA' }, reason: { type: 'string' },
            },
          },
        },
      },
    },
  }));
  // summary
  add('get', '/api/ext/v1/summary/morning', op('summary.morning_briefing'));

  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'LiftField External API',
      version: '1.0.0-phase1',
      description:
        'LiftField 승강기 현장 관리 외부 REST API (AI 플랫폼 비종속 · HTTP Bearer 키). ' +
        `Phase 1 공개 도구 ${PHASE1_TOOL_NAMES.length}개 + /me. ` +
        '관리자 키(lf_adm_…)는 회사 전체, 현장 키(lf_fld_…)는 본인 팀 데이터만 접근합니다. 타 회사·타 팀 대상은 404 입니다. ' +
        '구독·체험이 만료되면 키는 보존되고 읽기 도구(GET·me·parse)만 허용되며 쓰기 도구는 403 subscription_inactive_readonly 로 차단됩니다.',
    },
    servers: [{ url: SERVER_URL, description: 'LiftField 운영 서버' }],
    security: [{ bearerKey: [] }],
    tags: [
      { name: 'me', description: '키 정보' },
      { name: 'sites', description: '현장' },
      { name: 'units', description: '호기' },
      { name: 'faults', description: '고장' },
      { name: 'inspections', description: '점검' },
      { name: 'materials', description: '자재' },
      { name: 'summary', description: '요약' },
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
        ScopeCatalog: {
          type: 'object',
          description: '관리자 키 Scope(delete:permanent 는 잠금 고정) · 현장 키 고정 Scope',
          properties: { admin_scopes: { type: 'array', items: { type: 'string' }, example: ADMIN_SCOPE_KEYS }, field_scopes: { type: 'array', items: { type: 'string' }, example: FIELD_SCOPES } },
        },
      },
    },
    paths,
    'x-liftfield-tools': PHASE1_TOOL_NAMES.map((n) => ({ name: n, method: TOOL_SCOPES[n].method, path: `/api/ext/v1${TOOL_SCOPES[n].path}`, scope: TOOL_SCOPES[n].scope, write: TOOL_SCOPES[n].write, field_allowed: TOOL_SCOPES[n].fieldAllowed })),
    'x-liftfield-rate-limits': { admin: { per_minute: 120, per_day: 20000 }, field: { per_minute: 30, per_day: 1000 } },
  };

  return NextResponse.json(spec, { status: 200, headers: { ...NO_STORE_HEADERS, 'Access-Control-Allow-Origin': '*' } });
}
