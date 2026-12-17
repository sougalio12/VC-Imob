# Cadastro independente de imóveis

O formulário público em `/cadastro-imovel` envia os dados à Edge Function `property-intake`. O fluxo anterior de anúncio continua na função `property-ad`. No CRM, proprietários e gerentes da organização encontram a fila em **Captações → Cadastros de proprietários**.

## Publicação

1. Aplique a migration `20261217165804_independent_property_intake.sql` e confirme que o bucket `property-intake` é privado.
2. Publique a função `property-intake` com a rota pública sem JWT conforme `supabase/config.toml`. A função emite permissões de envio de duração limitada, valida o conteúdo e limita o volume no servidor. Ela usa `SELL_PROPERTY_ORGANIZATION_ID` da operação existente, `SELL_PROPERTY_RATE_LIMIT_SALT` para assinar as sessões e as credenciais internas injetadas pelo Supabase. `SELL_PROPERTY_ALLOWED_ORIGINS` pode incluir origens de homologação controladas.
3. Integre o PR pelo GitHub e aguarde o Cloudflare Pages publicar `main`. Confira a página em `/cadastro-imovel` e o recebimento no CRM.

Uma conversão gera um código VCI e cria um rascunho. O cadastro conserva todos os detalhes e o histórico. Para publicar pelo editor de imóveis, substitua as fotos privadas por imagens cuja divulgação foi autorizada. Arquivos de envios interrompidos se tornam elegíveis à remoção após 48 horas. A coleta limitada roda em segundo plano quando uma sessão de cadastro é iniciada.

## Reversão

Reverta o commit de integração pelo fluxo de PR e aguarde o novo deployment de `main`. Para interrupção imediata, no Cloudflare Pages selecione o deployment de produção anterior e use **Rollback to this deployment**. Preserve a migration e o bucket para manter as solicitações recebidas, os registros de consentimento, as fotos e a auditoria. Se precisar suspender também o envio direto à API, publique uma versão temporária de `property-intake` que responda HTTP 503. A função `property-ad` permanece independente.

## Conversor HEIC

A aplicação distribui o artefato CSP de `heic-to@1.6.7` em `js/vendor/heic-to-1.6.7.mjs`. O pacote inclui libheif. A licença e os fontes correspondentes acompanham a distribuição upstream.

- [Pacote publicado, licença e arquivos-fonte](https://registry.npmjs.org/heic-to/-/heic-to-1.6.7.tgz)
- [Código-fonte do libheif](https://github.com/strukturag/libheif)
