'use client';

// app/duty/page.tsx — 숙직표 단독 경로(기존 링크·딥링크 유지용)
//   2027-01-02 「근무·휴가」 통합 메뉴: 기본 메뉴는 /my-leave?tab=duty (탭) 이고, 이 경로는 같은 화면을 단독으로 그린다.
//   실제 화면은 components/duty/DutyMemberView.tsx (탭 안에서는 embedded 로 재사용).
import DutyMemberView from '@/components/duty/DutyMemberView';

export default function DutyPage() {
  return <DutyMemberView />;
}
