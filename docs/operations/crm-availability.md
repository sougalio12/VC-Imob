# Disponibilidade do CRM — 03/12/2026

## Causa e recuperação

O projeto Supabase `isbkhhobutbdtdtpaavn` foi pausado por inatividade no plano Free. O aviso oficial de 20/11/2026 precedeu a confirmação de pausa de 21/11/2026 às 02:16 UTC; também havia pausas anteriores. Antes da restauração, o hostname retornava NXDOMAIN, enquanto o frontend Cloudflare Pages respondia HTTP 200. Não era uma perda de dados nem uma indisponibilidade global do Supabase.

O proprietário restaurou o projeto pelo painel. Em 03/12/2026, os testes reais de site, CRM, JavaScript, Auth e RPC público retornaram HTTP 200. O proprietário confirmou login e carregamento de seus dados. A conexão administrativa disponível ao agente não autorizava esse projeto, portanto não foi possível consultar logs privados ou executar a restauração por essa conexão. Nenhuma alteração de esquema, RLS, credenciais ou dados foi necessária.

## Correções

O CRM diferencia indisponibilidade do servidor, conexão/timeout, credenciais inválidas, configuração, permissões e limite de requisições. Falhas transitórias preservam a sessão e oferecem nova tentativa; somente revogação explícita invalida a sessão. A falha ao consultar o plano não é mais apresentada como assinatura expirada. Nenhuma falha libera acesso. Não há repetição automática de gravações. Requisições e leitura do corpo possuem limites de tempo.

O cache estático foi versionado. O catálogo público, abertura, formulários e integrações não foram alterados. Os testes de banco usam PGlite local e fixtures; não acessam dados de produção.

## Monitor gratuito

`.github/workflows/availability.yml` executa às :13 e :43 de cada hora UTC, manualmente e na publicação inicial. Verifica conteúdo do site/CRM e JavaScript, Auth e a RPC de leitura `list_public_properties` do catálogo real. Não gera leads, usuários ou movimentações artificiais. A chave utilizada é a publicável já existente; não requer segredo administrativo.

Uma falha abre uma issue pelo `github-actions[bot]`; alterações do incidente geram atualização, sem repetir avisos idênticos. A recuperação comenta e fecha a issue. Apenas metadados técnicos são publicados, sem corpos de respostas, tokens ou registros. Os testes verificam abertura, deduplicação, atualização e recuperação contra API simulada. O primeiro ciclo real saudável deve ser verificado após o merge; ele não cria um incidente falso.

Para receber avisos por e-mail/app, habilite notificações de falhas de Actions e acompanhe Issues em **Watch → Custom → Issues** no GitHub. A entrega depende das preferências da conta. Uma checagem independente diária no ChatGPT também foi criada para avisar se o workflow ficar desativado, sem execução recente (3 horas), falhar ou não puder ser verificado. Essa checagem depende da automação e das notificações da conta e não fornece SLA.

## Limites e alternativas a R$ 0

- Supabase Free pode pausar projetos com baixa atividade em sete dias. Consultas úteis do aplicativo/monitor contribuem para atividade real, mas não garantem imunidade à pausa. Somente o plano pago oferece garantia contra pausa por inatividade; não foi contratado.
- GitHub Actions em repositórios públicos usa runners padrão gratuitos. Agendamentos podem atrasar e são desativados após 60 dias sem atividade do repositório. A checagem independente detecta o silêncio; reative o workflow no painel Actions quando necessário. Não gere commits artificiais para evitar essa proteção.
- Monitoramento externo gratuito ou Supabase self-hosted são alternativas legítimas. Self-hosting exige equipamento, backups, atualizações e operação próprios; não é uma migração automática sem risco/custo. Nenhuma migração foi feita.
- O monitor não realiza login com a conta do proprietário nem inspeciona linhas protegidas por RLS. HTTP 200 no catálogo não comprova sozinho o acesso autenticado; esse acesso foi confirmado pelo proprietário.

## Procedimento de incidente

1. Consulte [Actions](https://github.com/sougalio12/VC-Imob/actions/workflows/availability.yml) e a issue aberta, identificando quais componentes falharam.
2. Se Auth/banco falharem, verifique [status do Supabase](https://status.supabase.com/) e o [projeto](https://supabase.com/dashboard/project/isbkhhobutbdtdtpaavn). Se pausado, use **Resume project**, espere ficar ativo e execute novamente o monitor. Nunca recrie o projeto ou altere RLS para resolver pausa.
3. Se só frontend falhar, confira deployment/domínio/logs no Cloudflare Pages. Uma página de login HTTP 200 com Auth indisponível não significa CRM saudável.
4. Erros 401 de credenciais exigem autenticação válida; 403 de permissão exigem revisão de vínculo/permissão, preservando políticas; 402/540 exigem verificar o projeto/plano. Não confunda erro do proxy de rede com resposta HTTP do Supabase.
5. Confirme login e leitura de imóveis/leads com uma conta autorizada. Não envie senhas ao chat ou às issues. Valide recuperação e encerramento do incidente.

## Referências

- [Pausa no plano Free](https://supabase.com/docs/guides/platform/free-project-pausing)
- [Limites e preço](https://supabase.com/pricing)
- [Custos GitHub Actions](https://docs.github.com/en/actions/concepts/billing-and-usage)
- [Agendamentos e limites de inatividade](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
