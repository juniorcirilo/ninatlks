import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PersonaAutoReplyService } from '../messages/persona-auto-reply.service';
import { detectOptOutPhrase } from '../../common/opt-out.util';

/**
 * Shared contact/inbox/conversation/message upsert used by both the Twilio
 * SMS and Evolution (WhatsApp) inbound webhooks. Ported from the nearly
 * identical `handleSms`/`handleMessage` helpers in
 * supabase/functions/twilio-sms-incoming and supabase/functions/evolution-incoming.
 *
 * Auto-reply is invoked directly in-process right after a successful insert
 * (PersonaAutoReplyService, fire-and-forget — never throws). This replaces
 * the old `tg_trigger_auto_reply` Postgres trigger, which called out via
 * pg_net to a Supabase Edge Function that no longer exists in this backend
 * (see 20260807120000-DropLegacyAutoReplyTrigger.ts).
 *
 * Goes through `webhook_ingest_inbound_message`, a SECURITY DEFINER
 * function (migrations/20260720160000-InboundMessagingBypass.ts, extended in
 * 20260807110000-PersonaAutoReplyBypass.ts to return the conversation/message
 * ids) — an inbound webhook has no session/tenant context (it's an external
 * system authenticated by signature, not a user), and every table this
 * touches is RLS-enabled+forced keyed on auth.uid(). Without the bypass this
 * silently dropped every inbound message under real RLS.
 */
@Injectable()
export class InboundMessageService {
  private readonly logger = new Logger(InboundMessageService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly autoReply: PersonaAutoReplyService,
  ) {}

  async ingest(args: {
    accountId: string;
    channelId: string;
    channelType: 'sms' | 'whatsapp';
    inboxName: string;
    identifier: string;
    contactName: string;
    contactPhone?: string | null;
    sourceId: string;
    content: string;
    hasMedia: boolean;
    mediaUrls?: string[];
    /** Sobrescreve content_attributes (anexo salvo, resposta interativa…). */
    contentAttributes?: Record<string, unknown>;
    externalSourceIds: Record<string, unknown>;
  }): Promise<{ inserted: boolean }> {
    const {
      accountId,
      channelId,
      channelType,
      inboxName,
      identifier,
      contactName,
      contactPhone,
      sourceId,
      content,
      hasMedia,
      mediaUrls,
      contentAttributes: attributesOverride,
      externalSourceIds,
    } = args;

    const contentType = hasMedia ? 1 : 0;
    const contentAttributes =
      attributesOverride ??
      (hasMedia
        ? {
            kind: 'image',
            media_urls: mediaUrls?.length ? mediaUrls : undefined,
          }
        : { kind: 'text' });

    const [row] = await this.dataSource.query<
      {
        webhook_ingest_inbound_message: {
          inserted: boolean;
          conversation_id: string | null;
          inbox_id: string | null;
          message_id: string | null;
        };
      }[]
    >(
      `SELECT public.webhook_ingest_inbound_message($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb)`,
      [
        accountId,
        channelId,
        channelType,
        inboxName,
        identifier,
        contactName,
        contactPhone ?? null,
        sourceId,
        content,
        contentType,
        JSON.stringify(contentAttributes),
        JSON.stringify(externalSourceIds),
      ],
    );

    const result = row?.webhook_ingest_inbound_message;
    // Grupos não recebem resposta automática da persona nem contam como
    // resposta do contato (stop-on-reply/opt-out são 1:1, não de grupo).
    const isGroup = identifier.endsWith('@g.us');
    if (result?.inserted && result.conversation_id && result.message_id && !isGroup) {
      void this.autoReply.maybeReply({
        conversationId: result.conversation_id,
        triggeringMessageId: result.message_id,
      });
    }

    if (result?.inserted && !isGroup && (channelType === 'whatsapp' || channelType === 'sms')) {
      void this.applyReplySideEffects(accountId, identifier, channelType, content);
    }

    return { inserted: result?.inserted ?? false };
  }

  /**
   * Toda resposta inbound (WhatsApp/SMS) cancela os próximos passos
   * pendentes da cadência desse contato (stop-on-reply — antes só a cadência
   * de voz respeitava isso, via waiting_call_id) e, se o texto pedir opt-out
   * em linguagem livre, alimenta `dnc_list` (o STOP de SMS já tinha esse
   * caminho via trigger; WhatsApp e texto livre de SMS, não). Fire-and-forget
   * best-effort: nunca derruba o ingest da mensagem em si.
   */
  private async applyReplySideEffects(
    accountId: string,
    identifier: string,
    channelType: 'sms' | 'whatsapp',
    content: string,
  ): Promise<void> {
    try {
      const [contact] = await this.dataSource.query<
        { contact_id: string; phone_number: string | null }[]
      >(`SELECT * FROM public.webhook_contact_lookup($1, $2)`, [
        accountId,
        identifier,
      ]);
      if (!contact?.contact_id) return;

      const isOptout = detectOptOutPhrase(content);
      await this.dataSource.query(
        `SELECT public.webhook_apply_reply_side_effects($1, $2, $3, $4, $5, $6)`,
        [
          accountId,
          contact.contact_id,
          contact.phone_number,
          isOptout,
          isOptout ? `${channelType}_opt_out` : null,
          isOptout ? content.slice(0, 140) : null,
        ],
      );
    } catch (err) {
      this.logger.warn(
        `reply side effects falhou (account=${accountId} identifier=${identifier}): ${(err as Error).message}`,
      );
    }
  }
}
