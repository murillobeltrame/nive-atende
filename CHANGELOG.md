# Histórico de versões

## v0.14.1 — 29/12/2026

- **Atualizações direto da Nive:** o programa passa a buscar as versões novas no servidor da Nive. Nada muda no uso: no Windows ele continua se atualizando sozinho, e no Mac avisa e abre o download.

## v0.14.0 — 18/12/2026

- **Suporte da Nive sabe se o programa está funcionando:** ao conversar com o Nive ERP, o programa informa também se o WhatsApp está conectado, se o atendimento automático está ligado e se o computador é Windows ou Mac. Assim a Nive vê quando o Nive Atende da sua loja para de atender e pode avisar você. Nenhuma conversa, cliente ou mensagem vai junto.

## v0.13.1 — 12/12/2026

- Promoções: a validade vem só do fim cadastrado, com a hora quando acaba antes do fim do dia; a IA não repete datas escritas na descrição da campanha

## v0.13.0 — 2026-11-29

- **Vendedor amigo:** a IA é orientada a ajudar o cliente a escolher bem, mesmo que ele compre menos ou não compre agora. Isso inclui explicar por que recomenda um produto, citar um ponto fraco importante e avisar se a opção mais barata já resolve ou se nenhuma serve. Ela também é orientada a aceitar bem um "vou pensar", sem inventar pressa ou experiências nem empurrar outros produtos. São princípios, não frases prontas.
- **O jeito da loja vale mais:** o tom, a Personalidade e as regras da loja têm prioridade. A IA é orientada a só usar um tratamento mais íntimo se a Personalidade pedir ou a equipe já falar assim. O Vendedor amigo vem ligado, e a conferência antes do envio também leva esse jeito em conta. Para desligar: Ajustes → Personalidade.
- **Poucos emojis:** nas mensagens que a IA escreve, vai no máximo um emoji. Depois dele, pelo menos cinco mensagens da IA vão sem nenhum. Quem garante isso é o programa. Para não usar emojis, desligue "Usar emoji de vez em quando" em Ajustes → Personalidade. Se a resposta for só um emoji, ela é mantida para o cliente não ficar sem resposta.
- **Textos fixos sem emoji:** saíram os emojis das mensagens fixas ao cliente e do resumo diário enviado ao dono. O que a equipe escreve e a sua mensagem de fora do horário não mudam.
- **Créditos:** o Vendedor amigo adapta ideias de textos abertos, sem usar código deles. As fontes e as licenças estão em `docs/creditos.md`.

## v0.12.0 — 2026-11-29

- **A IA entende a sua loja:** ela monta um perfil com o ramo, o que a loja vende, como atender e o que não combina. Para isso, usa os produtos do Nive ERP, a Personalidade e as regras da loja. O perfil é refeito quando eles mudam; se mudarem só os tipos de produto, pode levar até um dia. Veja em Ajustes → Personalidade. Se algo estiver errado, corrija o texto, salve e clique em **Analisar de novo**.
- **Raciocínio no lugar do roteiro:** saíram o roteiro de venda e as perguntas prontas por ramo. A IA é orientada a pensar no que o cliente quer agora, no que já se sabe e se vale perguntar algo. Se houver conflito, a ordem é: segurança, regras da loja, Personalidade, perfil com o que ela aprendeu e orientações gerais.
- **Cada resposta que a IA escreve é conferida:** antes do envio, outra análise vê se ela faz sentido para a loja e a conversa. Se não fizer, a IA refaz uma vez. Se ainda houver um erro grave, nada é enviado e a equipe é chamada. Se essa análise falhar, a resposta pode sair só com as proteções do programa. As proteções de preço, estoque, reserva e contas continuam valendo.
- **Mensagens automáticas com motivo:** a IA é orientada a só enviar quando houver um motivo concreto para aquele cliente; o silêncio dele não basta. Lembretes e avisos de chegada ou de reserva não mantida são escritos para cada conversa. Se o novo texto mudar produto, número ou dia, vai o texto original. A mensagem de fora do horário continua a que você escreveu.
- **Aprende com a equipe:** no máximo uma vez por dia, e com pelo menos dois atendimentos novos, a IA pode tirar lições gerais das respostas da equipe em conversas que ela atendia. Filtros barram lições com números, dados pessoais ou assuntos como preço e desconto. Você vê e apaga as lições em Ajustes → Personalidade. Uma lição apagada não volta com o mesmo texto, e a IA é orientada a não recriá-la com outras palavras. Para parar de aprender e de usar as lições, desligue "Aprender com as respostas da equipe".
- **Custo e tempo:** a conferência vem ligada, usa mais crédito da IA e deixa a resposta um pouco mais demorada. Para desligar: Ajustes → Inteligência artificial → Conferir se cada resposta faz sentido. O perfil e as lições também usam um pouco de crédito.

## v0.11.0 — 2026-11-29

- **Criar rascunho no Nive ERP:** quando a IA tenta reservar e não consegue porque a loja exige cadastro, a quantidade passa do limite por pedido ou o ERP recusa, o pedido fica pronto para a equipe. O botão **Criar rascunho** aparece na conversa dentro do ERP e no aviso "Aguardando ação", para quem pode usar o PDV. Ele cria o rascunho e abre o PDV com o cliente encontrado, os produtos e as quantidades.
- **Cliente encontrado pelo ERP:** ele procura pelo telefone, depois pelo mesmo nome e por nome parecido. Se achar pelo nome, pede para conferir. Se houver mais de um possível, a escolha é sua. Se não achar nenhum, o rascunho abre sem cliente.
- **A quantidade que o cliente pediu:** se ele já disse "quero 3", a IA é orientada a usar 3 sem perguntar de novo.
- **Só até o disponível:** o programa não reserva mais do que o estoque disponível. Se o cliente pedir mais, a IA é orientada a dizer quantos há e perguntar se ele quer essa quantidade. Ao criar o rascunho, o ERP confere o estoque de novo, reduz a quantidade se precisar e avisa. Produto esgotado fica de fora e, se nada estiver disponível, o rascunho não é criado.
- **Sem rascunho repetido:** só uma tela cria o rascunho por vez. Depois, o botão da conversa vira **Abrir rascunho**. O pedido vale por 48 horas e fica guardado neste computador. Ele sai se a IA registrar a desistência do cliente antes de o rascunho ser criado.
- **Falta de cadastro sempre chama a equipe:** se a IA tentar reservar e a loja exigir cadastro, o programa chama a equipe mesmo que a IA esqueça. O aviso mostra os produtos e as quantidades. Pedidos feitos antes desta versão não ganham o botão.

## v0.10.0 — 2026-11-29

- **Apelido pesquisado na web:** quando o cliente pede "o perfume da abelhinha" ou "o do frasco dourado" e a loja ainda não tem esse apelido, a IA pode pesquisar qual é o produto antes de responder. Se o programa reconhecer o pedido por apelido e ela for responder sem pesquisar, ele segura a resposta e pede a pesquisa, uma vez. A web só sugere o nome: produto, preço e estoque vêm do Nive ERP. Sem confirmação, a IA é orientada a pedir a marca ou uma foto.
- **Esgotado não vira outro produto:** a lista que a IA usa para reconhecer apelidos agora inclui os produtos sem estoque. Se o cliente pediu um que acabou, ela é orientada a dizer isso e a oferecer outro só como alternativa.
- **Apelido só é guardado com o nome confirmado:** a IA precisa perguntar com o nome e o apelido ("É o Atheeri, o da abelhinha?") e o cliente precisa confirmar. Um "sim" para ver a foto ou separar o produto não conta.
- **Confira seus apelidos:** os que a IA aprendeu antes desta versão continuam em Ajustes → Apelidos de produtos, como "sem confirmação", mas ela não usa. Para voltar a usar um que esteja certo, cadastre-o de novo ali. Os cadastrados pela loja continuam valendo.
- **Custo e controle:** a pesquisa vem ligada e usa a sua chave da OpenAI ou do Claude. Custa cerca de US$ 0,01 por pesquisa, mais o uso da IA. São até 30 consultas novas por dia, e cada uma pode fazer mais de uma pesquisa. O que foi encontrado fica guardado por 30 dias. Com o Gemini, é preciso ter também a chave da OpenAI ou do Claude. Para desligar: Ajustes → Inteligência artificial → Pesquisar apelidos na web.

## v0.9.0 — 2026-11-29

- **"Bom dia" não traz assunto antigo:** se o cliente volta depois de 6 horas ou mais e só cumprimenta, a IA cumprimenta, pergunta em que pode ajudar e espera. Ela não recebe a conversa, as reservas nem as preferências antigas. Vale também na "Sugestão da IA" e no "Responder com a IA". A conversa segue normal se a equipe já puxou um assunto ou se há uma pendência recente com ela. As regras da loja para cumprimentos continuam valendo.
- **O cliente escolhe o assunto:** quando ele diz o que quer, a conversa antiga serve só de referência, com as datas. A IA é orientada a não retomar oferta, pergunta ou promessa antiga por conta própria.
- **Vendas conferidas no Nive ERP:** quando o cliente volta com um pedido, a IA vê se os produtos já conversados têm venda finalizada, em aberto, cancelada ou devolvida. Isso vale para clientes identificados, com a consulta de contas ligada, e as outras compras não são mostradas à IA. Se não der para conferir, ela é orientada a não dizer se o cliente comprou.
- **Menos mensagens desnecessárias:** a IA não retoma a conversa parada de quem só cumprimentou, nem quando encontra no ERP a venda finalizada do produto conversado. Com "só assuntos da loja" ligado, ela é orientada a não tratar uma mensagem pessoal como atendimento só por causa de uma compra antiga.
- **Só 1 disponível, sem perguntar a quantidade:** a busca avisa a IA quando só há 1 unidade disponível. Se ainda assim ela perguntar a quantidade e o programa reconhecer o produto, ele confere o estoque e pede para a IA refazer a resposta uma vez. Isso usa um pouco de crédito da IA.

## v0.8.0 — 2026-11-29

- **Apagar todas as conversas:** a lixeira no topo da lista de Conversas apaga, de uma vez, as mensagens, fotos e áudios guardados no programa, inclusive de conversas que não aparecem na lista. Ela pede confirmação e não dá para desfazer. No WhatsApp do celular, tudo continua.
- **O que fica:** conversas com reserva em aberto (o programa mostra quantas), reservas, regras, ajustes, apelidos, preferências dos clientes e quem pediu para não receber avisos. Se houver uma resposta sendo preparada ou enviada, nada é apagado.
- **Atenção às conversas que alguém assumiu:** ao apagar, a pausa da IA também some. Se o cliente escrever de novo com o atendimento automático ligado, a IA pode responder.
- **Aviso encerrado no Nive ERP:** ao apagar uma conversa, ou todas, o aviso dela no ERP também é encerrado. Se o ERP não responder, o programa tenta de novo.

## v0.7.0 — 2026-11-28

- **Regras da loja:** em Ajustes → Regras, complete a frase "Quando o cliente…" do seu jeito e escolha o que acontece: **chamar a equipe** ou **a IA atende** seguindo a sua orientação. Dá para criar até 30 regras e editar, desligar ou remover cada uma.
- **A IA confere pelo sentido:** antes de responder, ela compara as mensagens novas com as suas regras, considerando apelidos, gírias, erros de escrita, áudios transcritos e fotos. As proteções de preço, desconto e dados de clientes continuam valendo.
- **Aviso no Nive ERP e no celular:** quando uma regra chama a equipe, o aviso aparece no ERP e vai para o Nive Mobile de quem tem acesso a vendas e ativou as notificações, mesmo com a loja fechada. Nessa resposta, a IA não faz reserva. Se o cliente continua no mesmo assunto, o aviso não se repete enquanto a pendência está aberta; se outra regra valer, sai um aviso novo.
- **Na dúvida, a equipe é chamada:** se a IA estiver fora do ar, as mensagens esperam. Se a conferência não tiver uma resposta clara e houver uma regra de chamar a equipe ligada, ela é avisada.
- **Quando as regras valem:** com o atendimento automático ligado e em conversas que ninguém da equipe assumiu. Cada conferência usa um pouco de crédito da IA; sem regra ligada, não há esse gasto.

## v0.6.0 — 2026-11-28

- **Começou a digitar, você assumiu:** na primeira letra, a IA para naquela conversa, e a resposta que ela estava preparando é cancelada, se ainda não estiver sendo enviada. Vale também ao anexar um arquivo, gravar um áudio ou usar a sugestão da IA, aqui ou no Nive ERP (com o ERP atualizado). Pelo celular, a IA para quando a sua mensagem é enviada, porque o WhatsApp não avisa que você está digitando.
- **A IA só volta quando você quiser:** a pausa não termina mais sozinha. Para a IA voltar, clique em "Devolver para a IA" ou "Responder com a IA". **Isso vale também para quem responde pelo celular:** se ninguém devolver a conversa, a IA continua parada com aquele cliente. As conversas que já estavam com a equipe também ficam assim. A opção de minutos de pausa saiu dos Ajustes.
- **Ao devolver, a IA lê a conversa antes:** se a última mensagem é da loja, ela não manda nada. Se o cliente ficou sem resposta nas últimas 24 horas, ela lê as mensagens recentes, inclusive as da equipe, e decide se precisa responder.
- **Sem mensagem desnecessária:** depois de um "ok, obrigado", a IA pode não responder. Perguntas, pedidos e promessas em aberto, como "já vou separar", continuam precisando de resposta.
- **Mensagens automáticas com conferência:** lembretes, avisos de chegada e de reserva, retomadas de conversa e a mensagem de fora do horário só saem depois que a IA confere se ainda fazem sentido. Cada conferência usa um pouco de crédito da IA. Se não der para avisar o cliente sobre uma reserva, a equipe é chamada ou, se alguém já assumiu, aparece um aviso na conversa.
- **A equipe fica sabendo:** quando a equipe promete um retorno e o cliente cobra, a equipe é chamada. O mesmo acontece quando a IA diz que "a equipe vai confirmar". Ao chamar a equipe, a IA é orientada a não prometer prazo nem resultado, como reembolso.

## v0.5.1 — 2026-11-28

- **Prometeu a equipe, a equipe é avisada:** quando a IA diz ao cliente que alguém da loja vai ver, a pendência é aberta, mesmo que ela esqueça de chamar. Dúvidas como estacionamento e embalagem para presente, que a IA não sabe responder, agora chegam à equipe.
- **Pendência só fecha quando pode:** a IA não encerra mais sozinha assuntos que só a equipe decide, como desconto, troca e crediário, a não ser que o cliente desista. Falha ao reservar também continua com a equipe, até uma nova tentativa dar certo ou o cliente desistir.
- **Reservas mais seguras:** a IA não confirma uma reserva que não existe, não repete a reserva nem cancela uma reserva nova quando o cliente só agradece. Se o sistema não conseguir reservar, a equipe sempre é avisada.
- **Contas só para o titular:** quando o cliente pede a conta de outra pessoa, a IA não consulta, mesmo com CPF e data de nascimento, e esses dados não ficam guardados.
- **Aviso de chegada só com pedido ou aceite:** a IA pergunta antes e só registra o aviso se o cliente quiser.
- **Menos chamados sem necessidade:** para pedir o CPF ou o nome da reserva e para informar o endereço cadastrado, a IA tenta resolver antes de chamar a equipe.

## v0.5.0 — 2026-11-28

- **WhatsApp mais completo na tela do Nive ERP:** em Conversas do WhatsApp, o ERP agora mostra a foto do contato (de quem deixa a foto pública), as figurinhas e as fotos direto na conversa, vídeos e documentos maiores, e avisa quando o cliente está digitando ou gravando áudio.
- **Figurinhas favoritas:** na conversa do ERP, clique na estrela da figurinha que o cliente mandou para guardar. As favoritas e as recentes ficam no painel ao lado do campo de mensagem, prontas para enviar. Elas ficam guardadas aqui no computador da loja e continuam lá mesmo se a conversa for apagada. As figurinhas animadas do tipo novo do WhatsApp só abrem no celular e não podem ser guardadas.
- **Mais ações pelo ERP:** enviar foto, vídeo, arquivo (até 16 MB), áudio gravado e a localização da loja; responder citando uma mensagem; reagir com emoji (não pausa a IA); apagar para todos; e pedir a sugestão da IA.
- **Entregue e lida:** as mensagens enviadas a partir desta versão mostram no ERP quando foram entregues e lidas (se o cliente deixa a confirmação de leitura ligada).
- **Resposta mais rápida na tela do ERP:** com a tela aberta, o pedido chega aqui quase na hora, com menos consultas pela internet.

## v0.4.1 — 2026-11-28

- **Atualização sem ninguém clicar (Windows):** a versão nova já era baixada sozinha, mas só entrava quando alguém clicava em "Atualizar agora" ou fechava o programa. Agora ela entra sozinha quando o computador fica 10 minutos parado sem conversa no WhatsApp, ou de madrugada. O programa fecha e abre de novo em alguns segundos, do jeito que estava (na bandeja, se estava escondido), e as mensagens desse intervalo são respondidas quando ele volta. Nunca reinicia no meio de um atendimento.

## v0.4.0 — 2026-11-28

- **Conversas com cara de WhatsApp:** as mensagens agora aparecem em bolhas com ponta, agrupadas quando são da mesma pessoa, com a hora e os tiques dentro da bolha e o papel de parede ao fundo. No topo da bolha aparece quem respondeu: a IA (azul), você ou "Pelo celular" (verde).
- **Foto do contato:** quem tem foto de perfil no WhatsApp aparece com a foto; quem não tem aparece com o bonequinho cinza do WhatsApp, no lugar das iniciais coloridas.
- **Lista de conversas mais limpa:** busca arredondada com botão de limpar, filtros com ícone e contador, e a hora em verde quando tem mensagem não lida.
- **Dados do cliente que abrem e fecham:** o painel da direita ficou no formato de "dados do contato", com a foto grande, e abre ou fecha pelo botão ⓘ no topo da conversa. Em janela pequena ele começa fechado.
- **Caixa de digitação nova:** campo arredondado com a "Sugestão da IA" dentro dele e botão redondo para enviar ou gravar áudio. Rolou a conversa para cima? Aparece um botão para voltar à última mensagem.
- **Apagar para todos:** virou uma lixeira que aparece ao passar o mouse sobre a mensagem enviada.
- **Todas as telas padronizadas:** Pendências, Reservas, Testar IA, Consumo e Ajustes ganharam ícones nos títulos, botões e situações, com espaçamentos e tamanhos iguais em todo o programa.

## v0.3.23 — 2026-11-28

- **Conversas também pelo Nive ERP:** em Vendas → Conversas do WhatsApp, no ERP, dá para ler todas as conversas do Nive Atende no jeito do WhatsApp e responder, assumir ou devolver para a IA, de qualquer computador ou do celular. As conversas continuam só aqui no computador da loja: o ERP pede e o Nive Atende mostra na hora. Fotos e áudios carregam quando você clica. Para funcionar, o Nive Atende precisa estar aberto e com internet.
- **O aviso de cliente aguardando abre a conversa:** no Nive ERP, o botão Abrir do aviso "Cliente aguardando alguém da loja" leva direto para a conversa.

## v0.3.22 — 2026-11-28

- **Aviso de "aguardando ação" no Nive ERP:** quando um cliente fica esperando alguém da loja ou entra uma reserva pelo WhatsApp, aparece uma janela no canto do Nive ERP que toca até alguém clicar em Abrir ou Resolvido. O aviso também vai para o sino do ERP e para o celular de quem usa o Nive Mobile. A reserva sai sozinha da lista quando o rascunho é finalizado ou excluído, e a conversa quando alguém responde o cliente.
- **Ninguém com o ERP aberto? O aviso toca aqui:** se em 1 minuto nenhuma tela do Nive ERP mostrou o aviso (ou o ERP não respondeu), o Nive Atende vem para a frente e toca até alguém clicar em "Vou ver" ou abrir a conversa.

## v0.3.21 — 2026-11-28

- **Conversa da reserva fácil de ler no Nive ERP:** a conversa do WhatsApp vai na observação do rascunho com um identificador do Nive Atende. No ERP ela aparece como chat (cliente de um lado, atendimento do outro, com o horário), no balão da lista de rascunhos e no detalhe da venda. Impressa ou vista fora do ERP, continua legível como texto.

## v0.3.20 — 2026-11-28

- **Reserva aceita no Nive ERP:** o pedido de reserva não espera mais aprovação aqui no programa. Ele entra direto no sistema como venda em rascunho, com a conversa do WhatsApp na observação (no ERP, o ícone de balão ao lado do selo "Nive Atende" mostra a conversa sem abrir o rascunho). Para aceitar, é só deixar o rascunho e finalizar quando o cliente buscar; para recusar, exclua ou cancele o rascunho.
- **Cliente avisado quando a loja não mantém a reserva:** se o rascunho for excluído ou cancelado no sistema (ou a reserva for recusada aqui), a IA avisa o cliente na hora e oferece outra opção. Antes ele ficava esperando uma confirmação que não vinha.
- **"A última unidade acabou agora" quando não acabou:** o pedido do próprio cliente fazia o produto aparecer esgotado para ele. Agora a IA sabe que aquela unidade já está no pedido dele.
- **Data certa do fim da promoção:** promoção que termina em 30/11 às 23:59 aparecia como "vale até 01/12". Agora a data segue o horário de Brasília.
- **Formas de pagamento para o cliente:** permuta, vale-troca e outras formas de uso interno não são mais oferecidas no WhatsApp, e o que você escreve em "Sobre a loja" (ex.: "nunca dar opção parcelado") vale acima da lista do sistema.

## v0.3.19 — 2026-11-26

- **"Me manda todas as opções" agora vem com as opções:** quando o cliente pedia a lista de novo, a IA respondia "essas são as opções que temos" sem escrever os produtos. Agora, se o cliente pede a lista ("quais são mesmo?", "manda de novo", "me passa tudo que tem"), ela manda todos na mesma mensagem, com nome e preço, inclusive os que já tinha mostrado.

## v0.3.18 — 2026-11-26

- **Reserva cancelada não recebe mais lembrete:** antes de lembrar o cliente, o app confere a reserva no Nive ERP na hora. Se o rascunho foi cancelado, excluído ou finalizado por lá, o lembrete não sai. Se o cliente já disse na conversa que desistiu e a reserva ficou de pé, o app não lembra e manda a conversa para "precisa de você" conferir.
- **A IA sabe o que está separado de verdade:** ela recebe a situação atual das reservas do cliente (separadas, canceladas, vencidas) e não fala mais de produto "separado" que já foi cancelado.
- **"Cancela tudo" cancela tudo:** quando o cliente desiste de todas as reservas, a IA cancela todas de uma vez, em vez de uma só.
- **Cliente pode parar as mensagens automáticas:** lembrete de reserva e aviso de chegada trazem "É só responder PARAR". Respondendo PARAR (ou pedindo com as próprias palavras, como "para de me mandar mensagem"), o cliente não recebe mais lembretes, avisos nem retomadas de conversa; a IA continua respondendo o que ele perguntar. VOLTAR religa.
- **Controle na conversa:** no painel do cliente, "Mensagens automáticas" mostra se estão ligadas ou desligadas, e você pode mudar ali.

## v0.3.17 — 2026-11-25

- **Sem limite de respostas por conversa:** a IA não para mais depois de 30 respostas no dia na mesma conversa. Conversas que tinham ido para "precisa de você" por esse limite voltam a ser atendidas na próxima mensagem do cliente. A opção saiu de Ajustes → Inteligência artificial; o alerta de gasto mensal continua.

## v0.3.16 — 2026-11-25

- **Botão "Responder com a IA":** aparece no topo da conversa quando a última mensagem é do cliente e ninguém respondeu. A IA lê de novo o que ficou sem resposta e responde na hora, mesmo que as mensagens tenham chegado com o programa fechado, fora do horário ou com a IA pausada.
- **Localização da loja:** em Ajustes → Personalidade, cole o link do Google Maps (ou as coordenadas), confira o pino no mapa e salve. Quando o cliente perguntar onde fica, a IA responde com o endereço e manda o pino no WhatsApp. Na conversa, o botão de pino ao lado do anexo envia a localização na hora.
- **Mapinha dentro do programa:** localização enviada ou recebida aparece como um mapa com o pino na própria conversa; clicando, abre no Google Maps.

## v0.3.15 — 2026-11-25

- **A IA não larga mais o cliente depois de chamar a equipe:** quando um assunto precisa de alguém da loja, a conversa vai para "precisa de você", mas a IA continua no atendimento. Se o cliente voltar a falar, ela lê a mensagem: o que ela resolve (produto, preço, horário…) ela responde; se for o mesmo assunto, avisa que a equipe já está vendo, sem repetir a notificação; e se a nova mensagem resolver a pendência (o cliente explicou melhor, mudou de ideia), ela mesma tira a conversa das pendências. Quando alguém da equipe responde, a IA pausa como antes.
- **Formas de pagamento direto do sistema:** "aceita pix?", "passa cartão?" são respondidos com as formas de pagamento ativas no Nive ERP.
- **Crediário sempre com a equipe:** pedido de crediário, fiado, carnê ou "marcar na conta" vai sempre para a equipe decidir; a IA nunca aprova nem nega.
- **Cliente desistiu? A reserva é cancelada:** quando o cliente diz que não quer mais, a IA cancela a reserva. Se ela ainda esperava aprovação, some das pendências; se você já tinha aprovado, o rascunho é cancelado no sistema e o produto volta ao estoque. Venda já finalizada vai para a equipe.

## v0.3.14 — 2026-11-25

- **IA responde sobre promoções:** "tem promoção de vodka e red bull?" ia para "precisa de você". Agora a IA consulta no Nive ERP tudo o que está em promoção (preço de/por, leve 3 pague 2, X por R$ Y, desconto por quantidade, brinde acima de um valor e preço de atacado) e responde com a regra e os preços. Se não tiver promoção do que o cliente pediu, ela avisa e já mostra as opções com o preço normal.
- **Produto em promoção em destaque:** quando o cliente pergunta por um produto que está em promoção, a IA já fala do preço promocional, e o total ("quanto fica 2?") sai com o preço da promoção.
- **Menos passagem para humano em pergunta de produto:** se a IA tentar chamar a equipe por causa de produto, preço, estoque ou promoção, o app manda ela consultar o sistema e responder primeiro. Desconto, troca, reclamação e pedido para falar com uma pessoa continuam indo para a equipe.
- Precisa do Nive ERP atualizado hoje (já no ar); antes disso a IA responde com os preços normais.

## v0.3.13 — 2026-11-25

- **Menos conversas indo para "precisa de você" à toa:** quando a resposta da IA tinha um valor que não veio do sistema, ou ficava sem resposta, a conversa ia direto para a equipe. Agora a IA refaz a resposta uma vez, já sabendo o que corrigir, e só passa para humano se errar de novo.
- **Perguntas simples respondidas direto:** horário, preço, "tem?", "quanto fica?" e dúvidas da loja escritas no texto "Sobre a loja" são respondidas pela IA, sem chamar a equipe. Se a loja tem horário configurado, a IA já sabe informar.
- **Faixa de preço:** "o que tem de whisky até 100 reais?" traz só o que cabe no valor, do mais barato ao mais caro. Se nada couber, mostra os mais em conta.
- **Totais certos:** "quanto fica 2 cervejas e um gelo?" é calculado com os preços do sistema, sem conta de cabeça.
- **Conveniência, mercado e bebidas sem enrolação:** nesses ramos a IA mostra as opções com preço logo de cara, sem perguntar "é para você ou para presente?".
- **Mais paciência para entender:** gíria e erro de digitação ("qnto ta a coca 2l", "whiskey") viram busca; se não entender, a IA pergunta de novo antes de chamar a equipe.
- **Sem nome técnico na mensagem:** às vezes aparecia "transferir_para_humano" no fim do texto enviado ao cliente; não aparece mais.

## v0.3.12 — 2026-11-25

- **IA responde pedidos com faixa de preço:** quando o cliente perguntava algo como "o que tem de whisky até 100 reais?", a IA repetia "até R$ 100,00" na resposta e o app achava que era um preço inventado, passando a conversa para "precisa de você". Agora o valor que o próprio cliente escreveu, com ou sem "R$" ("até 100 reais", "uns 50 conto", "até cem"), é aceito e a IA responde normalmente. Preço de produto continua precisando vir do cadastro.

## v0.3.11 — 2026-11-25

- **IA volta a responder com o GPT-6.1 Terra:** com esse modelo (e outros novos da OpenAI), toda conversa ia para "precisa de você" com "erro ao gerar resposta", porque a OpenAI recusava as buscas de produto e reservas com o raciocínio ligado. Agora o app desliga o raciocínio só quando o modelo exige e a IA responde normalmente.

## v0.3.10 — 2026-11-25

- **Motivo real quando a IA falha:** quando a plataforma de IA recusava a resposta, a conversa ia para "precisa de você" só com "erro ao gerar resposta". Agora o motivo vem junto (por exemplo, modelo não liberado na conta ou imagem que não abriu), para saber o que ajustar.
- **Status da IA sem "IA ok" enganoso:** se as respostas estiverem falhando, a barra de status avisa "Respostas da IA falhando" com o motivo, mesmo que a chave esteja certa. O aviso some sozinho quando a próxima resposta dá certo.

## v0.3.9 — 2026-11-10

- **Telas em largura total:** Pendências, Reservas, Consumo e Configurações usam a janela inteira (antes sobrava uma faixa vazia à direita). Nas Configurações, em janela larga, os cartões ficam lado a lado.
- **Pendências mais úteis:** cada conversa mostra o motivo em destaque e há quanto tempo o cliente espera ("esperando há 5 min"). Novo botão **Marcar como resolvida**, que tira a conversa da lista e devolve para a IA.
- **Contato sem nome:** a conversa mostra o telefone em vez de ficar em branco.
- **Barra de status:** "WhatsApp desconectado" escrito certo, sem "0 mensagens aguardando", e o interruptor do atendimento automático fica apagado quando o atendimento está parado por outro motivo. "Desligado" não aparece mais em verde.
- **Telas vazias explicam** quando uma conversa ou reserva vai aparecer ali.
- **Menu lateral:** separador entre o dia a dia (Conversas, Pendências, Reservas) e as telas de uso eventual.
- **Mac:** menu do programa em português.

## v0.3.8 — 2026-11-10

- **O programa se atualiza sozinho (Windows):** o Nive Atende procura versão nova ao abrir e a cada 4 horas, baixa em segundo plano e mostra no topo da tela o aviso "Nova versão pronta" com o botão **Atualizar agora**. Ele fecha, instala e abre de novo em alguns segundos. Se você fechar o programa antes de clicar, ele já abre atualizado da próxima vez.
- **Mac:** o programa avisa que há versão nova e abre o download do instalador (no Mac ainda é preciso instalar por cima).
- **Configurações → Programa:** botão **Verificar atualização** para conferir na hora.
- Esta é a última versão que precisa ser instalada à mão no Windows.

## v0.3.7 — 2026-11-10

- **A IA tenta de novo sozinha:** quando a plataforma de IA falhava por um instante (limite de uso, fora do ar, internet oscilando), a mensagem do cliente ficava esperando e ninguém respondia. Agora o app tenta de novo em 15 s, 30 s, 1 min, 2 min e depois a cada 5 min, até a IA voltar. Se passar de 2 horas, a conversa vai para "precisa de você" em vez de responder atrasado.
- **Demora da IA não pausa mais a conversa:** quando a IA demorava demais para responder ou a conexão caía, a conversa era passada para humano e a IA ficava 2 horas sem responder aquele cliente. Agora isso conta como falha passageira e o app tenta de novo.
- **Áudio:** falha passageira ao transcrever também tenta de novo, em vez de passar para humano.
- **Conversa travada é liberada:** se um atendimento não terminar em 5 minutos, o app desiste dele e refaz, sem mandar resposta em dobro.
- **Registro de erros:** os erros do atendimento passam a ser gravados no arquivo `atendimento.log` da pasta de registros (sem o texto das mensagens), para descobrir depois por que a IA não respondeu.

## v0.3.6 — 2026-11-10

- **Conversa na ordem certa:** com o relógio do computador adiantado ou atrasado, as respostas da IA podiam aparecer antes da mensagem do cliente. O app agora mede a diferença do relógio pela API Nive e grava tudo na ordem em que aconteceu.
- **A IA não cumprimenta de novo:** quando a ordem saía errada, a IA perdia a própria resposta do histórico e dava "boa tarde" outra vez. Agora ela vê a conversa inteira e só cumprimenta no início do atendimento (ou se a conversa for retomada em outro dia).
- Reserva grava a data de criação pelo relógio do motor.

## v0.3.5 — 2026-11-03

- **Produto pelo apelido:** quando o cliente pede pelo apelido ou pelo jeito do frasco ("o perfume da abelhinha", "o do frasco dourado", "parecido com o X"), a IA pensa no produto real e busca por ele. Se não souber, lê os nomes de todo o catálogo daquele tipo e reconhece qual é, confirmando com o cliente e mandando a foto, antes de oferecer outras opções.
- **A IA aprende os apelidos:** quando o cliente confirma qual era o produto, ela guarda o apelido e, na próxima conversa, já traz o produto certo de primeira.
- **Configurações → Apelidos de produtos:** veja os apelidos que a IA aprendeu, cadastre os que você conhece (ex.: abelhinha → Atheeri) e remova os errados.
- **Nome escrito errado:** a busca acha o produto mesmo escrito de ouvido ou com erro de digitação ("aterri" → Atheeri).

## v0.3.4 — 2026-10-31

- **Cliente digitando:** quando o cliente está digitando ou gravando áudio, aparece "digitando…" / "gravando áudio…" na lista de conversas, no topo da conversa e embaixo da última mensagem (WhatsApp embutido e Evolution).
- **"Digitando…" da IA mais confiável:** o app reafirma que está "disponível" antes de cada "digitando…", então o cliente vê a IA digitando do começo ao fim, enquanto ela busca e pensa. Depois de responder, volta a ficar indisponível (a loja não fica "online" o tempo todo).
- **Zoom na foto:** clique na foto para abrir em tela cheia; roda do mouse/pinça ou clique amplia, arrastar move, duplo clique volta, Esc fecha.
- **Apagar conversa:** botão no painel do cliente, com confirmação. Apaga do app as mensagens e fotos (no celular continua); reservas ficam.

## v0.3.3 — 2026-10-31

- **A IA conhece o catálogo da loja:** o app lê os produtos com estoque na API Nive (atualiza a cada 3 horas) e passa para a IA quais tipos de produto a loja vende de verdade. Ela não oferece mais categorias que a loja não tem (ex.: roupa numa loja de perfumes).
- **Busca antes de dizer "temos":** a IA só confirma que tem algo depois de achar no estoque. Quando o cliente não sabe o que quer ou pergunta "o que vocês têm?", ela já mostra opções em vez de fazer mais perguntas.
- **Fala como alguém da equipe:** sem ressalvas de robô ("não tenho essa informação", "prefiro não afirmar") e sem "vou chamar alguém da loja" como se fosse de fora. Responde dúvidas de produto (para que serve, como usar) com o que sabe, como um vendedor. Se o cliente perguntar diretamente se é robô, não nega e passa para um colega da equipe.

## v0.3.2 — 2026-10-31

- **Escolha da plataforma de IA:** além da OpenAI (GPT), agora dá para usar a **Anthropic (Claude)** ou o **Google (Gemini)**, cada uma com a chave e os créditos do próprio lojista. Em Configurações → Inteligência artificial, com passo a passo de cada uma.
- **Todos os modelos para escolher:** lista agrupada (econômicos, equilibrados, avançados, topo de linha e gerações anteriores) com preço e custo aproximado por mil respostas. Inclui GPT-6 Luna/Terra/Sol/Astra e as gerações 5.x e 4.x; Claude Haiku/Sonnet/Opus 5.5 e Fable 5.1; Gemini 3.5 Flash-Lite, 3.8 Flash e 4 Argon. O botão Testar mostra também os modelos extras da sua conta, e há a opção de digitar outro.
- Novo padrão da OpenAI para instalações novas: **GPT-6 Luna** (mais novo e mais barato que o GPT-5 mini). Quem já escolheu um modelo continua com ele.
- Áudio: OpenAI e Gemini transcrevem sozinhos. Com o Claude, os áudios são transcritos pela OpenAI ou pelo Gemini se houver chave de um deles.
- O consumo estimado usa o preço de cada modelo de cada plataforma.

## v0.3.1 — 2026-10-31

- Mesmas novidades da 0.3.0 (o instalador da 0.3.0 não chegou a ser gerado): correção nos testes automáticos, que dependiam do fuso horário do computador.

## v0.3.0 — 2026-10-31

- **Testar IA (simulador):** nova tela para conversar com a IA como se fosse um cliente, com o catálogo real e as mesmas configurações, sem WhatsApp. Reservas e cadastros ali são só de teste.
- **Aprende com a equipe:** as últimas respostas que você e sua equipe mandaram viram exemplo do jeito da loja (valores e números são removidos). Pode desligar em Configurações → IA.
- **Foto do cliente:** quando o cliente manda foto de um produto ("tem esse?"), a IA vê a imagem e busca o mesmo ou o mais parecido no catálogo.
- **Marcar como lida:** os tracinhos ficam azuis quando a IA vai responder.
- **Avise-me quando chegar:** para produto esgotado, a IA oferece avisar; quando o estoque volta no sistema Nive, o cliente recebe a mensagem.
- **Lembrete de reserva:** algumas horas antes de vencer (padrão: 3 h), o cliente recebe um lembrete para buscar.
- **Retomar conversa parada:** se o cliente recebeu uma pergunta/opções e sumiu, a IA manda uma única mensagem leve depois de algumas horas (padrão: 4 h), só no mesmo dia.
- **Memória do cliente:** a IA anota preferências que o cliente contou (tamanho, gosto, para quem compra) e usa nas próximas conversas; aparecem em "A IA lembra" no painel do cliente, com opção de apagar.
- **Resumo do dia:** card em Consumo e, no horário escolhido, notificação e mensagem no seu celular (se informado).
- Mensagens por iniciativa própria só saem entre 8h e 20h30 e dentro do horário da loja.

## v0.2.16 — 2026-10-31

- A IA espera o cliente parar de digitar (ou de gravar áudio) antes de responder — WhatsApp embutido. Teto de 90 s para não travar.
- Uma resposta só: se o cliente manda outra mensagem enquanto a IA está pensando, o rascunho é descartado e ela responde tudo de uma vez (sem responder duas vezes a mesma coisa).
- Reserva com nome parecido com um cadastro: a IA pede nome e sobrenome; se houver cadastros parecidos (ex.: "Aliny" → "Aliny Rocker Beltrame"), o lojista confirma quem é na aprovação ou escolhe cadastrar um cliente novo. Nada é cadastrado sem essa confirmação, nem na reserva automática.

## v0.2.15 — 2026-10-31

- Nome do contato: as conversas mostram o nome que a pessoa definiu no próprio WhatsApp (também atualizado pela agenda de contatos do WhatsApp embutido).
- Renomear e salvar contato: botão de lápis no topo da conversa. O nome fica salvo no app e, se marcado, também nos contatos do WhatsApp (só no WhatsApp embutido). Deixar em branco volta ao nome do perfil. O nome do perfil continua visível como "~nome".

## v0.2.14 — 2026-10-31

- Foto de perfil do contato nas conversas, quando ele deixa a foto pública no WhatsApp (guardada por 24 h).
- Telefone completo e legível no lugar do número oculto: "+55 (48) 92002-5980". Contato sem nome aparece com o telefone formatado.

## v0.2.13 — 2026-10-31

- Foto + resposta numa mensagem só: quando a IA manda uma foto, a resposta vai como legenda da imagem (como no WhatsApp), em vez de foto com o nome do produto e depois outra mensagem.
- Corrigido o "[imagem]" que aparecia no começo de respostas da IA: o histórico não usa mais essa marcação para fotos enviadas pela loja, e marcações internas são removidas antes de enviar.

## v0.2.12 — 2026-10-31

- IA vendedora de verdade, para qualquer ramo: em pedido amplo ("tem perfume?", "quero uma roupa", "vende chocolate?") ela primeiro entende a necessidade com uma pergunta de vendedor (ex.: mais fresco, doce ou intenso; ocasião; tamanho; presente ou uso próprio) e só depois oferece 2–3 opções com o motivo de cada uma.
- A IA não repete produtos que já mostrou na conversa; em "só tem essas?" mostra apenas opções novas ou diz que são as que tem.
- Na conversa do app aparece o que a IA está fazendo: "Analisando a mensagem…", "IA pensando na resposta…", "Buscando produtos no sistema…", "Reservando o produto no sistema…".
- Correção: a análise "só assuntos da loja" falhava na OpenAI (chamada sem ferramentas) e acabava respondendo tudo.
- Dica na configuração do modelo para usar um modelo maior quando quiser respostas mais espertas.

## v0.2.11 — 2026-10-31

- Nova opção em Configurações → Reserva: "Informar ao cliente até quando fica reservado". Desligada, a confirmação sai sem data/horário limite e a IA também não fala em prazo (a validade continua valendo internamente).

## v0.2.10 — 2026-10-31

- "Responder só assuntos da loja" (ligado por padrão, em Configurações → Atendimento): antes de responder, a IA confere se a mensagem é sobre a loja. Conversa pessoal (família, amigos, fornecedores, representantes) fica sem resposta automática, sem "digitando…" e sem alerta, e aparece na conversa como "A IA não respondeu: parece conversa pessoal".
- Contatos pessoais não recebem o aviso de fora do horário.
- No meio de um atendimento da IA a análise não é repetida a cada mensagem (economiza e não atrasa). Se a análise falhar, o atendimento segue normal.

## v0.2.9 — 2026-10-31

- Botão "Cancelar reserva" na tela de Reservas (com confirmação): cancela o rascunho no sistema Nive, as peças voltam ao estoque e a reserva aparece como "Cancelada". Venda já finalizada não é cancelada por aqui.

## v0.2.8 — 2026-10-31

- Reservas acompanham o ERP: quando o rascunho é finalizado no sistema Nive, a reserva aparece como "Finalizada"; quando é excluído ou cancelado por lá, aparece como "Removida". A conferência roda a cada 2 minutos e ao abrir a tela de Reservas.
- Tela de Reservas mais limpa: nome do produto legível, número do pedido no lugar do código interno da venda.

## v0.2.7 — 2026-10-31

- Reserva em nome do cliente: a IA pergunta o nome completo quando o cliente não está identificado. O sistema procura esse nome no cadastro da Nive e, se não encontrar, cadastra o cliente novo (nome e telefone do WhatsApp) ao lançar o rascunho.
- A aprovação mostra em nome de quem é a reserva e avisa quando vai cadastrar um cliente novo ("Aprovar, cadastrar cliente e lançar rascunho"). Com vários clientes de mesmo nome, nada é vinculado nem cadastrado.
- Reserva vencida: se a venda não foi finalizada até o fim da validade, o rascunho é cancelado no ERP (as peças voltam ao estoque). Venda já finalizada nunca é mexida. Pode ser desligado em Configurações → Reserva.
- Pedido não aprovado dentro da validade vence e não pode mais ser aprovado.
- Mensagem de confirmação da reserva com o nome do produto legível e o nome do cliente.

## v0.2.6 — 2026-10-31

- O cliente vê "digitando…" no WhatsApp enquanto a IA busca as informações e prepara a resposta (renovado a cada 8 s até enviar).
- WhatsApp embutido: a loja fica "disponível" e inscrita na conversa, para o "digitando…" aparecer de fato no celular do cliente.

## v0.2.5 — 2026-10-31

- Mensagens da IA mais legíveis: um produto por linha, nome e preço em *negrito*, no máximo 3 opções por mensagem e uma pergunta no final.
- Nomes de produto em CAIXA ALTA chegam à IA já legíveis (ex.: "Perfume Connoisseur Woman Armaf 100 ml").
- A IA não informa a quantidade em estoque (só "última unidade" quando for o caso).
- Markdown que a IA eventualmente use é convertido para a formatação do WhatsApp.
- O app mostra *negrito*, _itálico_ e ~riscado~ nas conversas, como no WhatsApp.

## v0.2.4 — 2026-10-31

- IA vendedora: entende com naturalidade o que o cliente procura (para quem é, estilo, marca, quanto quer gastar), compara o catálogo antes de oferecer e recomenda as 2–3 melhores opções com estoque. Itens esgotados não são oferecidos.
- Novo campo "Contexto e personalidade da IA" em Configurações → Personalidade, para o lojista descrever a loja e o jeito de atender.
- A IA lê a conversa inteira até um limite configurável (padrão: 40 mensagens), lembrando o que o cliente já disse.
- A foto de produto enviada pela IA agora aparece na conversa do app.
- "Apagar para todos" nas mensagens enviadas pela loja; mensagens apagadas pelo cliente aparecem como apagadas (com opção de ver o original).

## v0.2.3 — 31/10/2026

- Corrige o pareamento do WhatsApp: mesma configuração da Evolution API (cliente "Chrome", sincronização inicial ligada, que o WhatsApp exige para o novo formato de contatos)
- Nova opção "Conectar com número de telefone": gera um código de 8 caracteres para digitar no celular, sem precisar da câmera
- Registro mais detalhado do pareamento para suporte

## v0.2.2 — 31/10/2026

- Corrige chaves que não eram salvas no Mac: se o Chaveiro do sistema falhar, a chave é guardada criptografada num arquivo protegido do app
- Botão de olho para mostrar/esconder a chave digitada; mostra o final da chave salva para conferência
- A chave é salva sozinha ao colar ou sair do campo, e o "Testar" salva o que está na tela antes de testar
- Mensagens claras quando falta a chave ou o slug, erro visível se não for possível salvar, e registro no log

## v0.2.1 — 31/10/2026

- Corrige o pareamento do WhatsApp ("Verifique sua conexão" no celular): o app passa a usar a versão atual do WhatsApp Web
- A janela do QR Code nunca mostra um código vencido e ganhou o botão "Gerar novo código"
- Registros (logs) da conexão do WhatsApp para suporte, com botão em Ajustes > Programa

## v0.2.0 — 31/10/2026

- WhatsApp embutido no programa (motor Baileys, o mesmo da Evolution): sem Docker, é só conectar e ler o QR Code; reconecta sozinho ao abrir
- Servidor Evolution externo continua disponível como opção avançada em Ajustes > Conexões
- Áudio gravado no app é convertido para mensagem de voz (OGG/Opus)
- Mensagem clara quando o servidor Evolution não responde

## v0.1.0 — 31/10/2026

- Primeira versão (MVP): atendimento automático no WhatsApp com IA, consulta de produtos e contas na API Nive, reserva em rascunho, transcrição de áudio, marcação IA × humano, barra de status, bandeja e instaladores para Mac e Windows
