// @mediabase/ui-ops — base-framework client plugin registering the shared
// Ops Console panel into ctx.ui so all mediabase products inherit ops-core
// observability, alerting, guarded terminal, and AI diagnostic UI automatically.

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@mediabase/connection'
import type {} from '@mediabase/ui'
import { OpsPanel } from './OpsPanel.tsx'

export {
  OpsPanel,
  type OpsAlertView,
  type OpsAuditView,
  type OpsDiagnosticView,
  type OpsExecResultView,
  type OpsMetricView,
  type OpsNodeView,
  type OpsStatusView,
} from './OpsPanel.tsx'

export const name = 'ui-ops'

export const inject = ['ui', 'rpc'] as const

export function apply(ctx: Context): void {
  const dispose = ctx.ui.register({
    id: 'ops-console',
    title: '运维监控',
    area: 'right',
    order: 90,
    component: ({ ctx: panelCtx }) => <OpsPanel ctx={panelCtx} />,
  })

  ctx.effect(() => () => dispose(), `${name}: panel`)
}
