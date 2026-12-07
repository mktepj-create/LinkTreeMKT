# Grupoepj | Vendas

Página de vendas (mobile) com painel administrativo completo.

- **Site público:** `https://seu-dominio/`
- **Painel:** `https://seu-dominio/admin` (login com usuário e senha)
- **Páginas criadas no painel:** `https://seu-dominio/p/nome-da-pagina`

## O que o painel faz

- **Visão geral** com indicadores do que está no ar.
- **Relatórios:** páginas vistas, visitantes, produtos mais e menos adicionados ao carrinho, produtos com mais cotações, vendedores com mais cotações, contatos diretos pela página dos vendedores, links mais clicados, gráfico por dia e filtro de período (7, 30, 90 dias ou 12 meses).
- **Cotações:** histórico de cada pedido enviado pelo WhatsApp (vendedor, itens, valores), com exportação em CSV.
- **Produtos:** cadastro manual ou importação por planilha CSV + ZIP de fotos; preços, promoção, início e fim programados, pausa.
- **Categorias**, **Vendedores**, **Página inicial**, **Páginas** (criador estilo Linktree), **Aparência** (cores), **Empresas**, **Redes sociais**, **Topo e rodapé**.
- **Loja:** produtos separados por categoria em fileiras que deslizam para o lado, com "Veja mais" abrindo a página da categoria; página própria para cada produto; botão Voltar flutuante.
- **Estoque:** campo de estoque em cada produto (e coluna `estoque` na planilha). Não aparece no site: com 1 unidade mostra "Últimas unidades!" e com 0 mostra "Esgotado".
- **Banner de destaques:** na página inicial e nas promoções, escolhe sozinho o mais visto, o mais procurado, o mais pedido, o maior desconto, as últimas unidades e os marcados como Destaque.
- **Fotos em lote:** em Produtos → Fotos em lote, envie várias fotos (soltas ou num ZIP) com o nome igual ao código do produto. Antes de aplicar, o painel lista os produtos que já têm foto e serão substituídos, os que vão receber foto e as fotos sem produto.
- **Usuários e níveis de acesso:** criar, editar e remover acessos, trocar a própria senha.
  - **Administrador:** faz tudo, inclusive gerenciar usuários.
  - **Editor:** edita e publica o conteúdo, vê relatórios.
  - **Consulta:** só vê a visão geral, relatórios e cotações.
- **Atualização automática:** o site e o painel conferem a cada 30 segundos se houve publicação nova e se atualizam sozinhos, sem recarregar a página.
- **Aparência:** cor de fundo ou foto de fundo (sempre com lente preta, com a intensidade ajustável). Textos, ícones, logo e botões mudam sozinhos para claro ou escuro conforme o fundo. Dá para desligar o contraste automático e escolher cada cor. O mesmo vale para as páginas criadas no estilo Linktree.
- **Histórico:** as últimas 40 publicações, com opção de restaurar qualquer uma.

## Publicar no Render (passo a passo)

O sistema guarda o banco de dados (conteúdo, usuários, senhas, relatórios e cotações) e as fotos em um **disco permanente**. No Render isso exige um serviço pago: o plano grátis apaga tudo a cada atualização e não aceita disco. O arquivo `render.yaml` já deixa tudo configurado: plano Starter, disco de 1 GB em `/var/data` e as variáveis.

### 1. Colocar os arquivos no GitHub (pelo navegador, sem programar)
1. Crie uma conta em github.com.
2. Clique em **+ → New repository**. Nome: `grupoepj-vendas`. Marque **Private**. Clique em **Create repository**.
3. Na página do repositório, clique em **uploading an existing file**.
4. Arraste **todo o conteúdo desta pasta** (não a pasta em si): `server.js`, `package.json`, `package-lock.json`, `seed-state.json`, `render.yaml`, `.node-version`, `README.md`, `.gitignore` e a pasta `public`.
   Os arquivos que começam com ponto ficam ocultos no Windows e no Mac. No Windows, ative **Exibir → Itens ocultos**. No Mac, aperte **Cmd + Shift + .** na pasta.
5. Clique em **Commit changes**.

### 2. Criar o serviço no Render
1. Crie uma conta em render.com (pode entrar com a conta do GitHub).
2. Clique em **New → Blueprint**.
3. Conecte o GitHub e escolha o repositório `grupoepj-vendas`.
4. O Render lê o `render.yaml` e mostra o serviço **grupoepj-vendas** com o disco **dados**.
5. Ele pede o valor de **ADMIN_PASSWORD**: digite a senha do primeiro administrador.
6. Clique em **Deploy Blueprint**. Em 2 a 4 minutos o status fica **Live**.

### 3. Testar
- Site: `https://grupoepj-vendas.onrender.com` (o endereço exato aparece no topo do serviço)
- Painel: o mesmo endereço com `/admin` no final
- Login: usuário `admin` e a senha que você digitou no passo 2.5

### 4. Colocar no domínio vendas.grupoepj.com.br
1. No serviço, vá em **Settings → Custom Domains → Add Custom Domain** e digite `vendas.grupoepj.com.br`.
2. O Render mostra um registro **CNAME** apontando para `grupoepj-vendas.onrender.com`.
3. No painel onde o domínio grupoepj.com.br é administrado (Registro.br, Cloudflare, HostGator etc.), crie esse CNAME com o nome `vendas`.
4. Volte ao Render e clique em **Verify**. O HTTPS é ativado sozinho.

### Atualizar o sistema depois
Envie os arquivos novos para o mesmo repositório do GitHub (**Add file → Upload files**). O Render publica sozinho. O banco e as fotos ficam no disco e não se perdem.

### Backup
O Render tira uma cópia do disco por dia e guarda por 7 dias (aba **Disks** do serviço). Para guardar uma cópia sua, use a aba **Shell** do serviço.

### Custos (dezembro de 2026)
Serviço Starter: 7 dólares por mês. Disco: 0,25 dólar por GB por mês (1 GB basta para começar). Os preços podem mudar: confira em render.com/pricing.

## Publicar na Railway

1. Crie um repositório no GitHub e envie esta pasta (sem `node_modules` e sem `data`).
2. Na Railway: **New Project → Deploy from GitHub repo** e escolha o repositório.
3. Em **Variables**, crie:
   - `NODE_ENV` = `production`
   - `ADMIN_USER` = usuário do primeiro administrador (opcional, padrão `admin`)
   - `ADMIN_PASSWORD` = senha do primeiro administrador (opcional, padrão `senha@123`)
   - `DATA_DIR` = `/data`
4. Em **Settings → Volumes**, adicione um volume montado em `/data`. É ele que guarda o banco de dados e as fotos; sem volume, tudo se perde a cada nova publicação.
5. Em **Settings → Networking**, gere um domínio ou adicione o seu.

O primeiro administrador é criado só na primeira vez que o sistema sobe. Depois, crie os outros pelo menu **Usuários** do painel.

## Usar o domínio vendas.grupoepj.com.br

1. Na Railway, em **Settings → Networking → Custom Domain**, adicione `vendas.grupoepj.com.br`.
2. A Railway mostra um registro **CNAME**. Cadastre-o no DNS do domínio grupoepj.com.br (no painel de onde o domínio está registrado).
3. Aguarde a propagação. O certificado HTTPS é gerado automaticamente.

## Requisitos

Node.js 22.13 ou mais novo (o banco de dados SQLite já vem dentro do Node).
Se `ADMIN_USER` e `ADMIN_PASSWORD` não forem definidos, o primeiro acesso é **usuário `admin`** e **senha `senha@123`**. No primeiro login o painel abre em **Minha conta** pedindo para trocar a senha.

Quem já tinha o sistema instalado com login por e-mail continua entrando com a mesma senha, usando o usuário `admin` ou o e-mail antigo.

## Rodar no computador

```bash
npm install
npm start
```

Abra `http://localhost:3000` e `http://localhost:3000/admin`.

## Backup

Tudo fica na pasta definida em `DATA_DIR`: o arquivo `grupoepj.db` (conteúdo, usuários, relatórios e cotações) e a pasta `uploads` (fotos). Para fazer backup, copie essa pasta.

## Privacidade dos relatórios

Os visitantes não fazem login. O site guarda apenas um identificador aleatório no navegador para contar visitantes únicos, sem nome, telefone ou IP.
