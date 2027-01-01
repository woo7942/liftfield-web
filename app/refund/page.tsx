import type { Metadata } from 'next';
import LegalShell from '@/components/legal/LegalShell';

export const metadata: Metadata = {
  title: '환불정책 · LiftField',
  description: 'LiftField 유료 구독 환불정책',
};

export default function RefundPage() {
  return (
    <LegalShell
      code="refund"
      kicker="REFUND POLICY"
      title="환불정책"
      lead="LiftField 유료 구독 결제의 환불 기준과 절차를 안내합니다."
    >
      <section>
        <h2>제1조 (목적과 적용 범위)</h2>
        <p>이 정책은 LiftField(이하 &ldquo;운영자&rdquo;)가 제공하는 유료 구독(개인·회사 플랜)의 결제와 환불에 적용됩니다.</p>
      </section>

      <section>
        <h2>제2조 (무료 체험)</h2>
        <ol>
          <li>개인 계정은 가입 후 14일, 회사 계정은 가입 후 1개월(30일) 동안 무료로 체험할 수 있습니다.</li>
          <li>무료 체험 기간에는 결제 수단을 등록하지 않으며, 체험 기간이 끝나도 자동으로 유료 결제가 이루어지지 않습니다.</li>
          <li>무료 체험 기간이 끝난 뒤 계속 이용하려면 유료 구독이 필요하며, 기간과 금액은 운영자가 이용 유형과 회사 규모에 맞춰 안내한 견적 또는 안내문에 따릅니다.</li>
        </ol>
      </section>

      <section>
        <h2>제3조 (유료 구독과 결제)</h2>
        <ol>
          <li>유료 구독의 기간과 금액은 운영자가 회사에 안내한 견적 또는 안내문에 따릅니다.</li>
          <li>결제가 확인되면 구독 기간이 적용되며, 구독 상태는 설정 화면 또는 운영자 안내로 확인할 수 있습니다.</li>
        </ol>
      </section>

      <section>
        <h2>제4조 (환불 기준)</h2>
        <table className="lg-table">
          <thead>
            <tr><th>사유</th><th>환불 기준</th></tr>
          </thead>
          <tbody>
            <tr><td>결제일로부터 7일 이내이고 유료 기능을 사용하지 않은 경우</td><td>전액 환불</td></tr>
            <tr><td>결제 오류·중복 결제·시스템 장애로 이용하지 못한 경우</td><td>전액 환불</td></tr>
            <tr><td>운영자의 귀책으로 서비스를 제공하지 못한 경우</td><td>이용하지 못한 기간을 비례 계산하여 환불하거나, 기간 연장 또는 재결제 중 이용자가 선택</td></tr>
            <tr><td>이용자의 단순 변심</td><td>이미 이용한 기간을 일할 계산하여 공제한 뒤 잔여 기간에 해당하는 금액 환불</td></tr>
          </tbody>
        </table>
        <p>다음의 경우에는 환불이 제한될 수 있습니다.</p>
        <ul>
          <li>약관을 위반하여 이용이 제한된 경우</li>
          <li>결제 수단의 정보가 사실과 다른 경우</li>
          <li>이벤트·할인으로 무상 제공된 기간</li>
        </ul>
      </section>

      <section>
        <h2>제5조 (환불 절차)</h2>
        <ol>
          <li><b>환불 요청</b>: <b>liftfield.co.kr</b> 문의 창구로 회사명, 결제일, 결제 금액, 결제 수단을 알려 주세요.</li>
          <li><b>확인·안내</b>: 접수 후 3영업일 이내에 결제 내역을 확인하고, 승인 또는 거절을 7영업일 이내에 안내합니다.</li>
          <li><b>환불 처리</b>: 환불은 원 결제 수단으로 진행되며, 카드사·은행 사정에 따라 실제 입금까지 3~10영업일이 걸릴 수 있습니다.</li>
          <li>결제 대행사 또는 카드사의 기준이 이 정책과 다른 경우에는 해당 기준이 함께 적용될 수 있습니다.</li>
        </ol>
      </section>

      <section>
        <h2>제6조 (문의)</h2>
        <p>환불과 구독에 관한 문의는 <b>liftfield.co.kr</b>을 통해 받습니다.</p>
        <p className="lg-note">
          사업자 정보(상호·대표자·사업자등록번호·소재지)와 이메일 연락처는 확정되는 대로 이 페이지에 게시합니다.
        </p>
      </section>

      <section>
        <h2>제7조 (시행일)</h2>
        <p>이 정책은 2027년 1월 1일부터 시행합니다.</p>
      </section>
    </LegalShell>
  );
}
