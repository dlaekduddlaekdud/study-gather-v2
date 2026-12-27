import { useSyncExternalStore } from 'react'
import { getServerStatus, subscribeToServer } from '../api/serverAvailability'

export function ServerConnectionNotice() {
  const status = useSyncExternalStore(subscribeToServer, getServerStatus)

  if (status === 'waking') {
    return (
      <aside className="server-notice" role="status">
        <strong>서버에 연결하고 있어요.</strong>
        <p>무료 서버를 시작하는 첫 접속은 3분 이상 걸릴 수 있어요. 준비되면 자동으로 이어집니다.</p>
      </aside>
    )
  }

  if (status === 'error') {
    return (
      <aside className="server-notice server-notice--error" role="alert">
        <strong>서버 연결이 예상보다 오래 걸리고 있어요.</strong>
        <p>스터디 목록은 서버가 준비되면 자동으로 표시됩니다. 다른 화면은 새로고침해 주세요. 입력 중인 내용은 초기화됩니다.</p>
        <button className="primary-button" type="button" onClick={() => window.location.reload()}>
          새로고침해 다시 연결
        </button>
      </aside>
    )
  }

  return null
}
