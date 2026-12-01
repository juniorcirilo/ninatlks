import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { DataSource } from 'typeorm';

/**
 * Alertas proativos de saúde de campanha (auditoria 2026-11-11, item
 * PRÓXIMO #10) — mesmo padrão do RateLimitAlertProcessor: tudo roda dentro
 * de uma função SECURITY DEFINER (`campaign_health_alert_tick`,
 * 20261111130000-PromisedPaymentAndCampaignHealthAlerts.ts) porque este job
 * cross-account não tem sessão/tenant pra escopar RLS.
 */
@Processor('campaign-health-alert')
export class CampaignHealthAlertProcessor extends WorkerHost {
  private readonly logger = new Logger(CampaignHealthAlertProcessor.name);

  constructor(private readonly dataSource: DataSource) {
    super();
  }

  async process(job: Job): Promise<{ inserted: number }> {
    this.logger.log(`running campaign-health-alert tick (job ${job.id})`);
    const inserted = await this.dataSource.query<
      { account_id: string; campaign_id: string; alert_kind: string }[]
    >(`SELECT * FROM public.campaign_health_alert_tick()`);

    this.logger.log(`campaign-health-alert tick: inserted=${inserted.length}`);
    return { inserted: inserted.length };
  }
}
