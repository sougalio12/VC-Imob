# Ficha de Captação de Imóvel

O cadastro grava a ficha original e enfileira o envio na mesma transação. A Edge Function `intake-reports` gera o PDF e processa a fila fora da requisição pública. O CRM registra quando o provedor aceitou a mensagem e exibe o histórico de tentativas.

O envio reutiliza `SELL_PROPERTY_EMAIL_MODE`, `RESEND_API_KEY`, `SELL_PROPERTY_FROM_EMAIL` e `SELL_PROPERTY_RECIPIENT_EMAIL`. O destino vem da configuração do servidor. Cada entrega usa o mesmo identificador nas retentativas. A fila espera 2, 10 e 30 minutos após falhas transitórias, dentro da janela de idempotência de 24 horas do Resend.

Em **Captações → Captação de imóveis**, cada ficha tem seu próprio histórico. **Gerar PDF atualizado** salva uma versão com os dados atuais e **Reenviar PDF por e-mail** envia a versão escolhida. Cadastros anteriores à ativação permitem gerar uma ficha com os dados disponíveis, mediante solicitação do corretor.

Quando o PDF ultrapassa 8 MB, o e-mail inclui a ficha e oferece acesso ao relatório fotográfico no CRM. O CRM exige autenticação e associação à organização para emitir uma URL de cinco minutos. A fonte Noto Sans tem sua licença junto ao código da função.

## Implantação e reversão

1. Aplique a migration de fila e versões.
2. Implante `intake-reports`, confirme que o bucket é privado e execute `supabase/operations/enable_intake_report_worker.sql` no Supabase de produção.
3. Integre o PR, verifique o deployment e confira uma mensagem com anexo na caixa de destino.

Para suspender envios e geração, execute `select cron.unschedule('intake-report-worker');`. Em seguida, reverta o PR pelo GitHub ou restaure o deployment anterior no Cloudflare. Preserve tabelas e bucket para manter as fichas, a fila e o histórico. Confira as entregas pendentes antes de reativar o agendamento.
