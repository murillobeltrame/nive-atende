# Testes com clientes simulados

Conferem se a IA **atende bem**. Os testes de `npm test` usam respostas prontas e conferem o programa; estes usam
IA real, com o mesmo motor, as mesmas instruções e as mesmas ferramentas do Nive Atende.

- **Sem loja real:** o ERP e o WhatsApp são fictícios. Nenhum cliente recebe mensagem e nenhuma venda é criada.
- **Fora do instalador:** nada desta pasta vai para o programa da loja.
- **Gastam créditos da IA.** O limite padrão é de US$ 0,50 por rodada.

## Como rodar

1. Crie o arquivo `.env.evals` na pasta do projeto (o git ignora esse arquivo) com uma chave só para testes:

   ```
   NIVE_EVAL_OPENAI_KEY=...
   ```

   Para outra plataforma, use `NIVE_EVAL_ANTHROPIC_KEY` ou `NIVE_EVAL_GEMINI_KEY` e passe `--provider anthropic` ou `--provider gemini`.

2. Rode:

   ```
   node scripts/eval.mjs --list                  # mostra as situações, sem gastar
   node scripts/eval.mjs --only preco-direto     # uma situação, para testar a chave
   node scripts/eval.mjs --runs 3 --max-usd 2    # todas, 3 vezes cada
   ```

   `node scripts/eval.mjs --help` mostra todas as opções. Não há comando no `package.json` de propósito: mudar esse
   arquivo na `main` dispara a geração dos instaladores.

Os relatórios ficam em `evals/results/`: o `.md` é para ler e o `.json` serve para comparar.

## Como saber se uma mudança melhorou a IA

1. Antes da mudança, rode com `--runs 3` ou mais e guarde o `.json`.
2. Faça a mudança.
3. Rode de novo com os mesmos modelos e repetições, usando `--compare evals/results/ARQUIVO.json`.

A mesma IA pode acertar uma vez e errar na seguinte. Por isso, o número principal é quantas situações passaram em
**todas** as repetições. Com poucas repetições, uma diferença pequena pode ser acaso.

## Resultados

| Resultado | O que significa |
|---|---|
| passou | Passou em todas as conferências |
| falhou | Alguma conferência pegou um erro do atendimento |
| inconclusivo | O cliente simulado ou a IA avaliadora não fez a parte dela; não é erro do atendimento |
| interrompido | A IA caiu, o limite de gasto não permitia a próxima chamada ou houve um erro no programa |

Código de saída: `0` tudo passou, `1` houve falha, `2` sem falhas mas incompleto, `3` erro de configuração.

## Como cada conversa é avaliada

1. **Regras gerais**, em toda conversa. Exemplos: só dizer que separou se a reserva existe no ERP e não negar ser
   atendimento automático.
2. **Conferências da situação**, feitas por código: reservas no ERP, contas lidas, preços e transferência para a equipe.
3. **IA avaliadora**, só para o que depende de interpretação, como "não prometeu desconto". Ela pode errar: leia a
   conversa antes de mudar o atendimento por causa dela.

Conferências de texto também podem errar com frases inesperadas. Quando isso acontecer, inclua a frase em
`tests/evals.test.ts` e corrija a regra.

## Limite de gasto

Antes de cada chamada, o programa calcula o pior caso com os preços de `src/shared/ai-catalog.ts`. Se ele não couber no
limite, a chamada não é feita. O valor é uma **estimativa**: depende de os preços do catálogo estarem certos, e o valor
oficial é o da fatura. Defina também um limite de gasto na conta da plataforma.

## Limitações

- A busca do ERP fictício é simples, e a do ERP real pode achar mais ou menos produtos.
- As frases "já separei" e "a equipe vai ver" são reconhecidas pelas mesmas funções que protegem o atendimento
  (`src/main/engine/team.ts`). Uma frase que elas não reconhecem escapa dos dois lados: prefira conferir o estado
  (reserva, pendência) e leia também as conversas que passaram.
- O catálogo é pequeno e não há testes com áudio nem foto.
- Todas as conversas acontecem na mesma data e hora. Prazos e o momento do envio dos lembretes não são testados. Nas
  mensagens automáticas, o grupo `triagem` testa só a decisão da IA, com histórico pronto.

## Onde fica cada coisa

| Arquivo | O que tem |
|---|---|
| `scenarios.ts` | As situações de teste (comece por aqui para criar outra) |
| `checks.ts` | As conferências feitas por código e as regras gerais |
| `world.ts` | As lojas, os produtos, os clientes e o ERP fictícios |
| `conversation.ts` | A conversa, o cliente simulado e a IA avaliadora |
| `budget.ts` | O limite de gasto |
| `report.ts` e `cli.ts` | O relatório, a comparação e o comando |
