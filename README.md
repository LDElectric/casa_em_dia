# Casa em Dia

PWA estático para organizar as finanças da casa. A tela principal mostra um mês por vez,
com Receitas, Gastos fixos, Gastos variáveis e Gastos adicionais.

## Tela mensal

- Navegue pelos meses no topo e consulte receitas, despesas, saldo e comprometimento da renda.
- Toque em um valor para editar. A edição abre uma folha na parte de baixo da tela (como nos apps
  de banco): nome do item, campo grande com R$, **A definir**, **Cancelar** e **Salvar** sempre
  visíveis, e o campo sobe junto com o teclado no iPhone. Tocar fora da folha ou usar Esc cancela.
- Toque no nome do item para renomear; o nome novo vale do mês aberto em diante.
- Um valor sem número aparece como **A definir**, tanto na lista quanto no detalhamento das
  Análises. No formulário de um item novo, marque **A definir depois** (ou deixe o valor vazio)
  quando ainda não souber o valor; com **Repetir todo mês**, a série fica como valor variável.
- Use **＋ Adicionar** no bloco correspondente para incluir um item avulso ou uma repetição mensal.
- Séries recorrentes existentes são preparadas pelo RPC `ensure_monthly_control_items`.
  Ao editar uma série fixa, é possível aplicar o novo valor aos próximos meses; ao excluir,
  escolha se ela volta no mês seguinte ou se a repetição termina.
- **Fechar mês e abrir o próximo** leva receitas e gastos fixos com seus valores. Gastos variáveis
  começam o mês novo como **A definir** e gastos adicionais não são herdados: eles ficam no mês em
  que aconteceram e só voltam pelo total da fatura do cartão. Se um mês estiver vazio, é possível
  trazer itens do mês anterior.
- Meses já fechados não mudam por causa do mês em uso: excluir um item no mês vigente não apaga o
  item do mês anterior, e renomear uma série vale só do mês aberto em diante.
- **Lembretes no celular** (no fim da tela do mês) ativam notificações por pessoa. Cada uma escolhe
  como quer ser chamada e recebe no máximo um lembrete por dia, em horário sorteado entre 08:00 e
  21:45, sem nada entre 22:30 e 07:00. O texto muda com a hora do dia e com a situação da casa.

## Análises e PDF

- A aba **Análises** permite consultar um mês, um ano ou um período personalizado.
- No mês, a seção **Leitura do mês** resume o fechamento em frases: saldo, comprometimento,
  bloco que mais pesou, maior gasto, comparação com o mês anterior e itens ainda A definir.
- O gráfico **Do que entrou ao saldo** mostra as receitas descendo pelos gastos fixos, variáveis e
  adicionais até o saldo final, e **O que mais pesou** ranqueia os maiores gastos do mês.
- Os indicadores usam os valores preenchidos em `monthly_control_items`; meses sem valores
  preenchidos aparecem como sem dados, não como valores zerados.
- O comprometimento é calculado pela soma das despesas dividida pela soma das receitas. As faixas
  iniciais são: até 60% verde, até 75% amarelo, até 85% laranja e acima de 85% vermelho. Sem
  receita informada, o percentual não é calculado.
- O botão **Exportar o relatório do mês em PDF**, na aba **Análises**, monta **A história do mês
  fechado** em uma folha A4: capa, números principais, leitura do mês, gráfico do saldo, blocos,
  maiores gastos e o que ainda está A definir. Ele só aparece para meses já fechados — meses em
  andamento mostram o aviso de que o relatório fica disponível depois do fechamento. A impressão
  abre a caixa do navegador; escolha **Salvar como PDF**. O relatório é montado no próprio
  dispositivo e não altera nem envia dados ao Supabase.
- Para ano ou período, a exportação continua imprimindo o painel de Análises (paisagem). Os
  gráficos mostram valores por grupo, receitas e despesas ao longo do período e a tendência
  do saldo.

O nome público, as URLs do app e os arquivos do PWA continuam sendo os do Casa em Dia.
`casa-em-dia.html` é a tela publicada e `index.html` mantém o redirecionamento da raiz.

## Supabase

O app usa o projeto configurado em `supabase-config.js` e mantém os dados nas tabelas
`household_members`, `monthly_control_items` e `recurring_items`. Os dados permanecem
compatíveis com os lançamentos mensais existentes. A autorização é aplicada pelas políticas
RLS do Supabase; a chave publishable no cliente é pública.

O acesso é por e-mail e senha, sem cadastro público. O responsável cria a casa; membros
convidados podem ativar o acesso pelo link de primeiro acesso. Redefinições de senha e convites
usam URLs de retorno que precisam estar permitidas em **Authentication → URL Configuration**.
Veja [`supabase/README.md`](./supabase/README.md) para detalhes de configuração.

## Build, testes e publicação

```sh
npm test
npm run build
```

O build copia os arquivos públicos para `dist/`. A publicação principal do PWA é no Cloudflare
Pages: teste localmente com `npm run pages:dev` e publique com
`npm run pages:deploy`. O workflow `.github/workflows/deploy-github-pages.yml` está disponível
para uma publicação manual alternativa no GitHub Pages. A manutenção diária do Supabase é
feita separadamente pelo workflow `.github/workflows/supabase-keepalive.yml`.

O build não publica migrações, arquivos locais, dados de casa ou segredos. A saída do PWA
mantém `casa-em-dia.html`, `app.js`, `analytics.mjs`, `supabase-config.js`, o manifesto e o
service worker com seus nomes atuais.
