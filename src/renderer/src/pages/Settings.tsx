import { useEffect, useState, type ReactNode } from "react";
import { MapPreview } from "../components/MapPreview";
import type { AiProviderId, AppSettings, ProductNickname, SecretKey, StoreMind, StoreRule, TestResult } from "../../../shared/types";
import { PROVIDER_IDS, PROVIDERS, TIER_LABEL, TIER_ORDER, type CatalogModel } from "../../../shared/ai-catalog";
import { MAX_RULE_INSTRUCTION, MAX_RULE_WHEN, MAX_RULES } from "../../../shared/rules";
import {
  IconBag,
  IconBell,
  IconChat,
  IconCheck,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconGear,
  IconMic,
  IconMonitor,
  IconPencil,
  IconPlug,
  IconShield,
  IconSmile,
  IconSpark,
  IconTagLabel,
  IconTrash,
  IconWallet,
  IconX,
} from "../components/Icons";
import { api } from "../lib/api";
import { useUpdateState } from "../components/UpdateBanner";

export type SettingsSection =
  | "conexoes"
  | "ia"
  | "atendimento"
  | "regras"
  | "reserva"
  | "contas"
  | "personalidade"
  | "apelidos"
  | "audio"
  | "app";

const SECTIONS: Array<{ id: SettingsSection; label: string; icon: ReactNode }> = [
  { id: "conexoes", label: "Conexões", icon: <IconPlug size={17} /> },
  { id: "ia", label: "Inteligência artificial", icon: <IconSpark size={17} /> },
  { id: "atendimento", label: "Atendimento", icon: <IconChat size={17} /> },
  { id: "regras", label: "Regras", icon: <IconShield size={17} /> },
  { id: "reserva", label: "Reserva", icon: <IconBag size={17} /> },
  { id: "contas", label: "Contas dos clientes", icon: <IconWallet size={17} /> },
  { id: "personalidade", label: "Personalidade", icon: <IconSmile size={17} /> },
  { id: "apelidos", label: "Apelidos de produtos", icon: <IconTagLabel size={17} /> },
  { id: "audio", label: "Áudio", icon: <IconMic size={17} /> },
  { id: "app", label: "Programa", icon: <IconMonitor size={17} /> },
];

interface Props {
  settings: AppSettings;
  section: SettingsSection;
  onSection: (s: SettingsSection) => void;
  onSettings: (s: AppSettings) => void;
  onConnectWhatsapp: () => void;
}

// ---------------------------------------------------------------- pequenos componentes

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <button className="ext-link" onClick={() => void api.openExternal(href)}>
      {children}
      <IconExternal size={12} />
      <span className="sr-only"> (abre no navegador)</span>
    </button>
  );
}

function Check({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="inline-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && (
          <>
            <br />
            <small style={{ color: "var(--muted)" }}>{hint}</small>
          </>
        )}
      </span>
    </label>
  );
}

const CONTEXT_PLACEHOLDER = `Somos uma loja de perfumes e cosméticos no centro da cidade, atendendo há 15 anos.
Fale de forma carinhosa e chame a cliente pelo nome quando souber.
Nossos campeões de venda são os perfumes importados; para presente, sugira os kits.
Entregamos na cidade de segunda a sábado. Aceitamos Pix, cartão e crediário.`;

function Text({
  label,
  value,
  onChange,
  hint,
  placeholder,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  placeholder?: string;
  type?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input className="input" type={type} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hint && <small>{hint}</small>}
    </label>
  );
}

function Num({
  label,
  value,
  onChange,
  min = 0,
  max,
  hint,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  hint?: string;
  step?: number;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className="input"
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <small>{hint}</small>}
    </label>
  );
}

function Feedback({ r }: { r: TestResult | null }) {
  if (!r) return null;
  return (
    <span className={`feedback ${r.ok ? "ok" : "fail"}`} role="status">
      {r.ok ? <IconCheck size={14} /> : <IconX size={14} />}
      {r.message}
    </span>
  );
}

// Chave digitada e ainda não salva: os botões "Testar" esperam este salvamento antes de testar.
let pendingSecretSave: Promise<void> | null = null;
export async function flushPendingSecret(): Promise<void> {
  if (pendingSecretSave) await pendingSecretSave.catch(() => undefined);
}

function SecretField({
  label,
  configured,
  ending,
  secretKey,
  placeholder,
  onSettings,
  hint,
}: {
  label: string;
  configured: boolean;
  /** Últimos caracteres da chave salva, para conferir sem expor a chave inteira. */
  ending?: string | null;
  secretKey: SecretKey;
  placeholder: string;
  onSettings: (s: AppSettings) => void;
  hint?: ReactNode;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (raw = value) => {
    const v = raw.trim();
    if (!v) return;
    setBusy(true);
    setError(null);
    const p = (async () => {
      try {
        onSettings(await api.setSecret(secretKey, v));
        setValue("");
        setVisible(false);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    })();
    pendingSecretSave = p;
    await p;
    if (pendingSecretSave === p) pendingSecretSave = null;
  };
  return (
    <div className="field">
      <span className="field-label">
        {label}{" "}
        <span className={`key-state ${configured ? "on" : "off"}`}>
          {configured ? (
            <>
              <IconCheck size={12} /> configurada{ending ? ` · termina em ${ending}` : ""}
            </>
          ) : (
            "não configurada"
          )}
        </span>
      </span>
      <div className="btn-row" style={{ flexWrap: "nowrap" }}>
        <label className="sr-only" htmlFor={`secret-${secretKey}`}>
          {label}
        </label>
        <div className="secret-input">
          <input
            id={`secret-${secretKey}`}
            className="input"
            type={visible ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder={configured ? "•••••••• (cole uma nova para trocar)" : placeholder}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void save()}
            // salva sozinho ao colar ou ao sair do campo: ninguém precisa lembrar de clicar em Salvar
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (pasted.trim()) {
                e.preventDefault();
                setValue(pasted);
                void save(pasted);
              }
            }}
            onBlur={() => value.trim() && void save()}
          />
          <button
            type="button"
            className="secret-eye"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? "Esconder a chave" : "Mostrar a chave"}
            aria-pressed={visible}
            disabled={!value}
            title={value ? (visible ? "Esconder" : "Mostrar") : "Mostra o que você digitar ou colar"}
          >
            {visible ? <IconEyeOff size={18} /> : <IconEye size={18} />}
          </button>
        </div>
        <button className="btn" onClick={() => void save()} disabled={busy || !value.trim()}>
          {busy ? "Salvando…" : "Salvar chave"}
        </button>
        {configured && (
          <button
            className="btn danger"
            onClick={async () => onSettings(await api.clearSecret(secretKey))}
            aria-label={`Remover ${label}`}
          >
            Remover
          </button>
        )}
      </div>
      {error ? <small style={{ color: "var(--danger-ink, #8A2A12)" }}>{error}</small> : hint && <small>{hint}</small>}
    </div>
  );
}

function useDraft<T>(initial: T) {
  const [draft, setDraft] = useState<T>(initial);
  const key = JSON.stringify(initial);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setDraft(initial), [key]);
  return [draft, setDraft] as const;
}

function SaveBar({
  onSave,
  dirty,
}: {
  onSave: () => Promise<void>;
  dirty: boolean;
}) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [msg, setMsg] = useState("");
  return (
    <div className="section-save">
      <button
        className="btn primary"
        disabled={!dirty || state === "saving"}
        onClick={async () => {
          setState("saving");
          try {
            await onSave();
            setState("saved");
            setTimeout(() => setState("idle"), 2500);
          } catch (e) {
            setMsg(e instanceof Error ? e.message : String(e));
            setState("error");
          }
        }}
      >
        {state === "saving" ? "Salvando…" : "Salvar"}
      </button>
      {state === "saved" && (
        <span className="feedback ok" role="status">
          <IconCheck size={14} /> Configurações salvas
        </span>
      )}
      {state === "error" && (
        <span className="feedback fail" role="alert">
          {msg}
        </span>
      )}
      {dirty && state === "idle" && <span className="feedback" style={{ color: "var(--muted)" }}>Alterações não salvas</span>}
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- seções

function ConnectionsSection({ settings, onSettings, onConnectWhatsapp }: Omit<Props, "section" | "onSection">) {
  const initial = { nive: settings.nive, evolution: settings.evolution };
  const [d, setD] = useDraft(initial);
  const [niveTest, setNiveTest] = useState<TestResult | null>(null);
  const [evoTest, setEvoTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const embedded = settings.evolution.mode !== "evolution";
  // o modo vale na hora (o botão Conectar usa o modo escolhido)
  const setMode = async (mode: "embedded" | "evolution") => {
    setEvoTest(null);
    const s = await api.saveSettings({ evolution: { mode } });
    onSettings(s);
    setD({ ...d, evolution: { ...d.evolution, mode } });
  };

  const test = async (which: "nive" | "evo") => {
    setTesting(which);
    try {
      await flushPendingSecret();
      // testa com o que está na tela: salva antes o endereço/slug digitados
      if (!same(d, initial)) onSettings(await api.saveSettings(d));
      if (which === "nive") setNiveTest(await api.testNive());
      else setEvoTest(await api.testEvolution());
    } catch (e) {
      const r = { ok: false, message: e instanceof Error ? e.message : String(e) };
      if (which === "nive") setNiveTest(r);
      else setEvoTest(r);
    } finally {
      setTesting(null);
    }
  };

  return (
    <>
      <div className="card">
        <h2 className="card-title">Sistema Nive</h2>
        <p className="card-sub">
          O Nive Atende consulta produtos, estoque, clientes e contas pela API da Nive. Gere a chave no ERP em{" "}
          <b>Integração via API</b> (escopo “Vendas, estoque e cadastros”) e cole aqui.
        </p>
        <div className="stack">
          <div className="grid-2">
            <Text
              label="Endereço da API"
              value={d.nive.baseUrl}
              onChange={(v) => setD({ ...d, nive: { ...d.nive, baseUrl: v } })}
            />
            <Text
              label="Identificador da loja (slug)"
              value={d.nive.storeSlug}
              placeholder="ex.: minha-loja"
              hint="É o nome da loja usado no endereço do ERP."
              onChange={(v) => setD({ ...d, nive: { ...d.nive, storeSlug: v } })}
            />
          </div>
          <SecretField
            label="Chave de API da Nive"
            secretKey="niveApiKey"
            configured={settings.nive.hasApiKey}
            ending={settings.nive.apiKeyEnd}
            placeholder="sl_live_..."
            onSettings={onSettings}
            hint="A chave fica criptografada neste computador."
          />
          <div className="btn-row">
            <button className="btn" onClick={() => test("nive")} disabled={testing === "nive"}>
              {testing === "nive" ? "Testando…" : "Testar conexão"}
            </button>
            <Feedback r={niveTest} />
          </div>
        </div>
      </div>
      <div className="card">
        <h2 className="card-title">WhatsApp</h2>
        <p className="card-sub">Escolha como o Nive Atende se conecta ao WhatsApp da loja e depois leia o QR Code com o celular.</p>
        <div className="stack">
          <div className="radio-group" role="radiogroup" aria-label="Como conectar o WhatsApp">
            <label>
              <input type="radio" name="waMode" checked={embedded} onChange={() => void setMode("embedded")} />
              <span>
                <b>Dentro do programa</b> (recomendado)
                <br />
                <small style={{ color: "var(--muted)" }}>Não precisa instalar mais nada. É só conectar e ler o QR Code.</small>
              </span>
            </label>
            <label>
              <input type="radio" name="waMode" checked={!embedded} onChange={() => void setMode("evolution")} />
              <span>
                <b>Servidor Evolution externo</b> (avançado)
                <br />
                <small style={{ color: "var(--muted)" }}>Para quem já tem uma Evolution API rodando (por exemplo no Docker).</small>
              </span>
            </label>
          </div>
          {!embedded && (
            <>
              <div className="grid-3">
                <Text
                  label="Endereço do servidor"
                  value={d.evolution.baseUrl}
                  onChange={(v) => setD({ ...d, evolution: { ...d.evolution, baseUrl: v } })}
                />
                <Text
                  label="Nome da instância"
                  value={d.evolution.instanceName}
                  onChange={(v) => setD({ ...d, evolution: { ...d.evolution, instanceName: v } })}
                />
                <Num
                  label="Porta para receber mensagens"
                  value={d.evolution.webhookPort}
                  min={1024}
                  max={65535}
                  onChange={(v) => setD({ ...d, evolution: { ...d.evolution, webhookPort: v } })}
                />
              </div>
              <SecretField
                label="Chave do servidor (apikey)"
                secretKey="evolutionApiKey"
                configured={settings.evolution.hasApiKey}
                ending={settings.evolution.apiKeyEnd}
                placeholder="a mesma AUTHENTICATION_API_KEY da Evolution"
                onSettings={onSettings}
              />
            </>
          )}
          <div className="btn-row">
            <button className="btn" onClick={() => test("evo")} disabled={testing === "evo"}>
              {testing === "evo" ? "Testando…" : "Testar"}
            </button>
            <button className="btn primary" onClick={onConnectWhatsapp}>
              Conectar WhatsApp
            </button>
            <button className="btn danger" onClick={() => void api.whatsappLogout()}>
              Desconectar
            </button>
            <Feedback r={evoTest} />
          </div>
        </div>
      </div>
      <SaveBar dirty={!same(d, initial)} onSave={async () => onSettings(await api.saveSettings(d))} />
    </>
  );
}

const SECRET_OF: Record<AiProviderId, SecretKey> = { openai: "openaiApiKey", anthropic: "anthropicApiKey", gemini: "geminiApiKey" };
const OTHER_MODEL = "__outro__";

/** Custo aproximado de 1.000 respostas (≈3.000 tokens lidos e 300 escritos por resposta). */
function costPer1000(m: CatalogModel): string {
  const usd = ((3000 * m.inUsd + 300 * m.outUsd) / 1_000_000) * 1000;
  return usd < 1 ? `US$ ${usd.toFixed(2).replace(".", ",")}` : `US$ ${usd.toFixed(usd < 10 ? 1 : 0).replace(".", ",")}`;
}

function priceLabel(m: CatalogModel): string {
  const n = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: v < 1 ? 2 : 0, maximumFractionDigits: 2 });
  return `US$ ${n(m.inUsd)} / ${n(m.outUsd)}`;
}

function ProviderGuide({ provider }: { provider: AiProviderId }) {
  if (provider === "anthropic")
    return (
      <div className="card">
        <h2 className="card-title">Como criar sua chave da Anthropic (Claude) e colocar créditos</h2>
        <p className="card-sub">A Anthropic é a empresa do Claude. Você paga direto para ela, só o que usar.</p>
        <ol className="guide">
          <li>
            <div>
              <b>Crie uma conta</b> em <Ext href="https://platform.claude.com">platform.claude.com</Ext>.
              <div className="callout" style={{ marginTop: 8 }}>
                A assinatura do <b>Claude Pro/Max não inclui créditos para programas</b>. São cobranças separadas.
              </div>
            </div>
          </li>
          <li>
            <div>
              <b>Coloque créditos</b> em <Ext href="https://platform.claude.com/settings/billing">Settings › Billing</Ext>{" "}
              (o mínimo costuma ser US$ 5). Deixe a recarga automática desligada para só gastar o que colocou.
            </div>
          </li>
          <li>
            <div>
              <b>Crie a chave</b> em <Ext href="https://platform.claude.com/settings/keys">API keys</Ext>, clique em{" "}
              <b>Create Key</b> e dê o nome <b>Nive Atende</b>. Ela começa com <code>sk-ant-</code> e só aparece uma vez.
            </div>
          </li>
          <li>
            <div>
              <b>Cole a chave abaixo</b> e clique em <b>Testar</b>.
            </div>
          </li>
        </ol>
        <div className="callout info" style={{ marginTop: 14 }}>
          O Claude <b>não transcreve áudio</b>. Para a IA entender os áudios dos clientes, cadastre também uma chave da
          OpenAI ou do Gemini (só para os áudios; as respostas continuam pelo Claude).
        </div>
      </div>
    );
  if (provider === "gemini")
    return (
      <div className="card">
        <h2 className="card-title">Como criar sua chave do Google Gemini</h2>
        <p className="card-sub">O Gemini é a IA do Google. Dá para começar na cota grátis e depois ativar o faturamento.</p>
        <ol className="guide">
          <li>
            <div>
              <b>Entre</b> em <Ext href="https://aistudio.google.com">aistudio.google.com</Ext> com uma conta Google.
            </div>
          </li>
          <li>
            <div>
              <b>Crie a chave</b> em <Ext href="https://aistudio.google.com/apikey">Get API key</Ext> ›{" "}
              <b>Create API key</b>. Ela começa com <code>AIza</code>.
            </div>
          </li>
          <li>
            <div>
              <b>Cole a chave abaixo</b> e clique em <b>Testar</b>.
            </div>
          </li>
          <li>
            <div>
              <b>Para atender de verdade, ative o faturamento</b> (Billing) no projeto da chave. A cota grátis tem limite
              de mensagens por minuto e por dia; quando acaba, a IA para até o dia seguinte.
            </div>
          </li>
        </ol>
        <p className="card-sub" style={{ marginTop: 14, marginBottom: 0 }}>
          Na cota grátis o Google pode usar as conversas para melhorar os produtos dele. Com o faturamento ativo, não.
        </p>
      </div>
    );
  return (
    <div className="card">
      <h2 className="card-title">Como criar sua chave da OpenAI e colocar créditos</h2>
      <p className="card-sub">
        A OpenAI é a empresa do ChatGPT. Você paga direto para ela, só o que usar. Leva uns 5 minutos.
      </p>
      <ol className="guide">
        <li>
          <div>
            <b>Crie uma conta</b> em <Ext href="https://platform.openai.com">platform.openai.com</Ext>. Pode usar o
            mesmo login do ChatGPT.
            <div className="callout" style={{ marginTop: 8 }}>
              Atenção: a assinatura do <b>ChatGPT Plus não inclui créditos para programas</b>. São cobranças separadas.
            </div>
          </div>
        </li>
        <li>
          <div>
            <b>Cadastre um cartão.</b> Abra{" "}
            <Ext href="https://platform.openai.com/settings/organization/billing/overview">
              Settings › Billing (Configurações › Cobrança)
            </Ext>{" "}
            e clique em <b>Add payment details</b>.
          </div>
        </li>
        <li>
          <div>
            <b>Coloque créditos.</b> Na mesma página, clique em <b>Add to credit balance</b> e escolha o valor (o mínimo
            costuma ser US$ 5). Recomendamos o modo <b>pré-pago</b> e <b>desligar a recarga automática</b>: assim você só
            gasta o que colocou.
          </div>
        </li>
        <li>
          <div>
            <b>Crie a chave.</b> Abra <Ext href="https://platform.openai.com/api-keys">API keys</Ext>, clique em{" "}
            <b>Create new secret key</b> e dê o nome <b>Nive Atende</b>.
          </div>
        </li>
        <li>
          <div>
            <b>Copie a chave</b> (começa com <code>sk-</code>). Ela <b>só aparece uma vez</b>. Se perder, é só criar outra.
          </div>
        </li>
        <li>
          <div>
            <b>Cole a chave abaixo</b> e clique em <b>Testar</b>. Se der erro de saldo, confira se o crédito foi adicionado.
          </div>
        </li>
        <li>
          <div>
            <b>Acompanhe o gasto</b> em <Ext href="https://platform.openai.com/settings/organization/usage">Usage</Ext> no
            site da OpenAI, ou na tela <b>Consumo</b> deste programa.
          </div>
        </li>
      </ol>
      <p className="card-sub" style={{ marginTop: 14, marginBottom: 0 }}>
        Os nomes dos menus no site da OpenAI podem mudar com o tempo. Se não encontrar algum, procure por “Billing” e “API
        keys”.
      </p>
    </div>
  );
}

/** Lista de modelos agrupada por categoria, com os da conta do lojista que não estão no catálogo. */
function ModelPicker({
  provider,
  value,
  accountModels,
  onChange,
}: {
  provider: AiProviderId;
  value: string;
  accountModels: string[];
  onChange: (v: string) => void;
}) {
  const info = PROVIDERS[provider];
  const known = new Set(info.models.map((m) => m.id));
  const extra = accountModels.filter((id) => !known.has(id));
  const inList = known.has(value) || extra.includes(value);
  const [custom, setCustom] = useState(!inList && value !== "");
  const selected = info.models.find((m) => m.id === value) ?? null;
  const account = new Set(accountModels);

  return (
    <label className="field">
      <span>Modelo das respostas</span>
      <select
        className="select"
        value={custom ? OTHER_MODEL : value}
        onChange={(e) => {
          if (e.target.value === OTHER_MODEL) setCustom(true);
          else {
            setCustom(false);
            onChange(e.target.value);
          }
        }}
      >
        {TIER_ORDER.map((tier) => {
          const list = info.models.filter((m) => m.tier === tier);
          if (!list.length) return null;
          return (
            <optgroup key={tier} label={TIER_LABEL[tier]}>
              {list.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} · {priceLabel(m)}
                  {m.recommended ? " · recomendado" : ""}
                  {accountModels.length && !account.has(m.id) ? " · não aparece na sua conta" : ""}
                </option>
              ))}
            </optgroup>
          );
        })}
        {extra.length > 0 && (
          <optgroup label="Outros modelos da sua conta">
            {extra.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </optgroup>
        )}
        <option value={OTHER_MODEL}>Outro (digitar o nome do modelo)…</option>
      </select>
      {custom && (
        <input
          className="input"
          style={{ marginTop: 6 }}
          placeholder={`ex.: ${info.defaultModel}`}
          value={value}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      <small>
        {selected ? (
          <>
            {selected.note} Preço por 1 milhão de tokens (lidos / escritos): {priceLabel(selected)}. Mil respostas custam
            perto de {costPer1000(selected)}.
          </>
        ) : (
          <>Modelo fora da lista: o consumo é estimado por aproximação.</>
        )}{" "}
        Clique em Testar para conferir os modelos liberados na sua conta.
      </small>
    </label>
  );
}

function AiSection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = {
    provider: settings.ai.provider ?? "openai",
    openai: { model: settings.openai.model, transcribeModel: settings.openai.transcribeModel },
    anthropic: { model: settings.anthropic.model },
    gemini: { model: settings.gemini.model, transcribeModel: settings.gemini.transcribeModel },
  };
  const [d, setD] = useDraft(initial);
  const { provider: _provider, ...aiInit } = settings.ai;
  const [ai, setAi] = useDraft(aiInit);
  const [results, setResults] = useState<Partial<Record<AiProviderId, TestResult>>>({});
  const [models, setModels] = useState<Partial<Record<AiProviderId, string[]>>>({});
  const [testing, setTesting] = useState(false);

  const p = d.provider;
  const info = PROVIDERS[p];
  const keyOf = (id: AiProviderId) => (id === "openai" ? settings.openai : id === "anthropic" ? settings.anthropic : settings.gemini);
  const model = d[p].model;
  const setModel = (v: string) => setD({ ...d, [p]: { ...d[p], model: v } });

  // quem vai transcrever os áudios com a escolha atual (o Claude não transcreve)
  const transcriber: AiProviderId | null = info.transcribes
    ? p
    : settings.openai.hasApiKey
      ? "openai"
      : settings.gemini.hasApiKey
        ? "gemini"
        : null;

  const test = async () => {
    setTesting(true);
    try {
      await flushPendingSecret();
      // testa com o modelo escolhido na tela, mesmo antes de salvar
      const res = await api.testAi(p, model.trim() || undefined);
      setResults((r) => ({ ...r, [p]: res }));
      if (res.models?.length) setModels((m) => ({ ...m, [p]: res.models }));
    } catch (e) {
      setResults((r) => ({ ...r, [p]: { ok: false, message: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <div className="card">
        <h2 className="card-title">Plataforma de IA</h2>
        <p className="card-sub">
          Escolha qual empresa responde seus clientes. Cada uma cobra direto de você, na chave e nos créditos que você
          cadastrar. Dá para trocar quando quiser.
        </p>
        <div className="radio-group" role="radiogroup" aria-label="Plataforma de IA">
          {PROVIDER_IDS.map((id) => {
            const k = keyOf(id);
            const rec = PROVIDERS[id].models.find((m) => m.recommended);
            return (
              <label key={id}>
                <input type="radio" name="aiProvider" checked={p === id} onChange={() => setD({ ...d, provider: id })} />
                <span>
                  <b>{PROVIDERS[id].name}</b>
                  {settings.ai.provider === id && " · em uso"}{" "}
                  <span className={`key-state ${k.hasApiKey ? "on" : "off"}`}>
                    {k.hasApiKey ? (
                      <>
                        <IconCheck size={12} /> chave configurada
                      </>
                    ) : (
                      "sem chave"
                    )}
                  </span>
                  <br />
                  <small style={{ color: "var(--muted)" }}>
                    {id === "openai" && "GPT-6 Luna, Terra, Sol e Astra, além das gerações 5 e 4. Entende áudio."}
                    {id === "anthropic" && "Claude Haiku, Sonnet, Opus e Fable. Não transcreve áudio sozinho."}
                    {id === "gemini" && "Gemini Flash-Lite, Flash e Argon. Entende áudio e tem cota grátis para testar."}
                    {rec ? ` Recomendado para atendimento: ${rec.label}.` : ""}
                  </small>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      <ProviderGuide provider={p} />

      <div className="card">
        <h2 className="card-title">Chave e modelo · {info.name}</h2>
        <div className="stack">
          <SecretField
            key={p}
            label={`Chave da ${info.company}`}
            secretKey={SECRET_OF[p]}
            configured={keyOf(p).hasApiKey}
            ending={keyOf(p).apiKeyEnd}
            placeholder={info.keyPlaceholder}
            onSettings={onSettings}
            hint="A chave fica criptografada neste computador e nunca é enviada para a Nive."
          />
          <div className="btn-row">
            <button className="btn" onClick={test} disabled={testing}>
              {testing ? "Testando…" : "Testar"}
            </button>
            <Feedback r={results[p] ?? null} />
          </div>
          <div className="grid-2">
            <ModelPicker key={p} provider={p} value={model} accountModels={models[p] ?? []} onChange={setModel} />
            {p === "openai" && (
              <Text
                label="Modelo de transcrição de áudio"
                value={d.openai.transcribeModel}
                onChange={(v) => setD({ ...d, openai: { ...d.openai, transcribeModel: v } })}
                hint="Usado para entender os áudios dos clientes. Padrão: gpt-transcribe."
              />
            )}
            {p === "gemini" && (
              <Text
                label="Modelo que transcreve os áudios"
                value={d.gemini.transcribeModel}
                onChange={(v) => setD({ ...d, gemini: { ...d.gemini, transcribeModel: v } })}
                hint="O Gemini ouve o áudio e devolve o texto. O Flash-Lite é o mais barato para isso."
              />
            )}
            {p === "anthropic" && (
              <div className="field">
                <span>Áudios dos clientes</span>
                <div className={`callout ${transcriber ? "info" : ""}`}>
                  {transcriber
                    ? `Os áudios serão transcritos pela ${PROVIDERS[transcriber].company}, com a chave que você já cadastrou.`
                    : "Sem chave da OpenAI ou do Gemini, os áudios não serão entendidos: a conversa passa para você."}
                </div>
              </div>
            )}
          </div>
          {d.provider !== settings.ai.provider && (
            <div className="callout">
              Você escolheu <b>{info.name}</b>. Clique em <b>Salvar</b> para a IA começar a responder por ela.
              {!keyOf(p).hasApiKey && " Antes, cole a chave acima."}
            </div>
          )}
          <div className="grid-2">
            <Num
              label="Alerta de gasto mensal (US$)"
              value={ai.monthlyAlertUsd}
              step={1}
              onChange={(v) => setAi({ ...ai, monthlyAlertUsd: v })}
              hint="Avisamos quando o gasto estimado do mês passar deste valor."
            />
            <Num
              label="Mensagens anteriores que a IA lê"
              value={ai.historyMessages ?? 40}
              min={6}
              max={100}
              onChange={(v) => setAi({ ...ai, historyMessages: v })}
              hint="Quanto mais, melhor ela lembra da conversa (e um pouco maior o custo). Padrão: 40."
            />
          </div>
          <div className="stack">
            <Check
              label="Aprender com as respostas da equipe"
              checked={ai.learnFromStore ?? true}
              onChange={(v) => setAi({ ...ai, learnFromStore: v })}
              hint="A IA usa respostas recentes da equipe como exemplo do jeito da loja e, no máximo uma vez por dia, tira delas lições gerais (veja em Personalidade). Valores e números são removidos."
            />
            <Check
              label="Conferir se cada resposta faz sentido"
              checked={ai.reviewReplies ?? true}
              onChange={(v) => setAi({ ...ai, reviewReplies: v })}
              hint="Antes de enviar, outra análise compara a resposta com a loja, as regras e a conversa. Se não fizer sentido, a IA refaz; se o erro grave continuar, a equipe é chamada. Usa mais crédito da IA e a resposta demora um pouco mais."
            />
            <Check
              label="Pesquisar apelidos na web"
              checked={ai.webNicknames ?? true}
              onChange={(v) => setAi({ ...ai, webNicknames: v })}
              hint="Se o cliente pedir “o perfume da abelhinha”, a IA descobre o nome antes de responder. Usa a OpenAI ou o Claude: cerca de US$ 0,01 por pesquisa, mais o uso da IA. Com o Gemini, precisa da chave de um deles."
            />
          </div>
        </div>
      </div>
      <SaveBar
        dirty={!same(d, initial) || !same(ai, aiInit)}
        onSave={async () =>
          onSettings(
            await api.saveSettings({
              openai: { model: d.openai.model.trim(), transcribeModel: d.openai.transcribeModel.trim() },
              anthropic: { model: d.anthropic.model.trim() },
              gemini: { model: d.gemini.model.trim(), transcribeModel: d.gemini.transcribeModel.trim() },
              ai: { ...ai, provider: d.provider },
            }),
          )
        }
      />
    </>
  );
}

const DAY_NAMES = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function AttendanceSection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = settings.attendance;
  const [d, setD] = useDraft(initial);
  const [ignoredText, setIgnoredText] = useState(initial.ignoredNumbers.join("\n"));
  const ignoredKey = initial.ignoredNumbers.join("\n");
  useEffect(() => setIgnoredText(ignoredKey), [ignoredKey]);
  const ignored = ignoredText
    .split(/\n|,/)
    .map((s) => s.replace(/\D/g, ""))
    .filter(Boolean);
  const draft = { ...d, ignoredNumbers: ignored };
  const bh = d.businessHours;
  return (
    <>
      <div className="card">
        <h2 className="card-title">Atendimento automático</h2>
        <div className="stack">
          <Check
            label="Responder automaticamente os clientes"
            checked={d.autoEnabled}
            onChange={(v) => setD({ ...d, autoEnabled: v })}
            hint="Desligado, o programa só mostra as conversas; ninguém recebe resposta automática."
          />
          <Check
            label="Responder só assuntos da loja"
            checked={d.onlyStoreTopics ?? true}
            onChange={(v) => setD({ ...d, onlyStoreTopics: v })}
            hint="Antes de responder, a IA confere se a mensagem é sobre a loja. Conversa pessoal (família, amigos, fornecedores) fica sem resposta automática, para você responder."
          />
          <Check
            label="Retomar conversa parada"
            checked={d.followUpEnabled ?? true}
            onChange={(v) => setD({ ...d, followUpEnabled: v })}
            hint="Se o cliente recebeu opções e parou de responder, a IA manda UMA mensagem leve depois do tempo abaixo (só no mesmo dia, entre 8h e 20h30)."
          />
          {(d.followUpEnabled ?? true) && (
            <Num label="Retomar depois de (horas)" value={d.followUpHours ?? 4} min={1} max={20} onChange={(v) => setD({ ...d, followUpHours: v })} />
          )}
          <Check
            label="Avise-me quando chegar"
            checked={d.backInStock ?? true}
            onChange={(v) => setD({ ...d, backInStock: v })}
            hint="Quando o produto está esgotado, a IA oferece avisar o cliente. Quando o estoque volta no sistema Nive, ele recebe a mensagem."
          />
          <Check
            label="Marcar como lida quando a IA for responder"
            checked={d.markAsRead ?? true}
            onChange={(v) => setD({ ...d, markAsRead: v })}
            hint="O cliente vê os tracinhos azuis, como quando uma pessoa lê a mensagem."
          />
          <Check
            label="Respeitar horário de funcionamento"
            checked={bh.enabled}
            onChange={(v) => setD({ ...d, businessHours: { ...bh, enabled: v } })}
          />
          {bh.enabled && (
            <>
              <div className="field">
                <span className="field-label">Dias de funcionamento</span>
                <div className="days" role="group" aria-label="Dias de funcionamento">
                  {DAY_NAMES.map((name, i) => (
                    <button
                      key={name}
                      className="day-toggle"
                      aria-pressed={bh.days.includes(i)}
                      onClick={() =>
                        setD({
                          ...d,
                          businessHours: {
                            ...bh,
                            days: bh.days.includes(i) ? bh.days.filter((x) => x !== i) : [...bh.days, i].sort(),
                          },
                        })
                      }
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid-3">
                <Text label="Abre às" type="time" value={bh.start} onChange={(v) => setD({ ...d, businessHours: { ...bh, start: v } })} />
                <Text label="Fecha às" type="time" value={bh.end} onChange={(v) => setD({ ...d, businessHours: { ...bh, end: v } })} />
              </div>
              <label className="field">
                <span>Mensagem fora do horário</span>
                <textarea
                  className="textarea"
                  value={d.outOfHoursMessage}
                  onChange={(e) => setD({ ...d, outOfHoursMessage: e.target.value })}
                />
                <small>Enviada uma vez por conversa quando alguém chama fora do horário.</small>
              </label>
            </>
          )}
        </div>
      </div>
      <div className="card">
        <h2 className="card-title">Ritmo e pausas</h2>
        <div className="stack">
          <div className="grid-2">
            <Num label="Espera mínima antes de responder (s)" value={d.replyDelayMinSec} onChange={(v) => setD({ ...d, replyDelayMinSec: v })} />
            <Num label="Espera máxima (s)" value={d.replyDelayMaxSec} onChange={(v) => setD({ ...d, replyDelayMaxSec: v })} />
          </div>
          <small style={{ color: "var(--muted)" }}>
            A espera deixa a conversa mais natural e junta mensagens que o cliente manda em sequência.
          </small>
          <small style={{ color: "var(--muted)" }}>
            Quando você começa a digitar ou a gravar um áudio aqui ou no Nive ERP, a IA para nessa conversa. Pelo celular, ela para quando a mensagem é enviada. Ela só volta quando você
            clica em "Devolver para a IA" ou "Responder com a IA".
          </small>
          <Num
            label="Responder mensagens recebidas com o programa fechado até (min)"
            value={d.catchUpWindowMinutes}
            onChange={(v) => setD({ ...d, catchUpWindowMinutes: v })}
            hint="Ao abrir o programa, mensagens mais antigas que isso ficam para você responder."
          />
          <label className="field">
            <span>Números ignorados (um por linha)</span>
            <textarea
              className="textarea"
              value={ignoredText}
              placeholder={"5548999990000\n5547988887777"}
              onChange={(e) => setIgnoredText(e.target.value)}
            />
            <small>Fornecedores, família, equipe: a IA nunca responde esses números.</small>
          </label>
        </div>
      </div>
      <SaveBar dirty={!same(draft, initial)} onSave={async () => onSettings(await api.saveSettings({ attendance: draft }))} />
    </>
  );
}

function ReservationSection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = settings.reservation;
  const [d, setD] = useDraft(initial);
  return (
    <>
      <div className="card">
        <h2 className="card-title">Reserva de produtos</h2>
        <p className="card-sub">
          Quando o cliente pede para separar um produto, a reserva entra no sistema Nive como uma <b>venda em
          rascunho</b>, com a conversa do WhatsApp na observação. Você confere por lá: finaliza na retirada ou exclui
          o rascunho — se excluir ou cancelar, o cliente é avisado aqui pelo WhatsApp.
        </p>
        <div className="stack">
          <div className="grid-3">
            <Num label="Validade da reserva (horas)" value={d.validityHours} min={1} onChange={(v) => setD({ ...d, validityHours: v })} />
            <Num label="Máximo de unidades por pedido" value={d.maxQtyPerOrder} min={1} onChange={(v) => setD({ ...d, maxQtyPerOrder: v })} />
          </div>
          <Check
            label="Exigir cliente cadastrado para reservar"
            checked={d.requireCustomer}
            onChange={(v) => setD({ ...d, requireCustomer: v })}
            hint="Se o número não estiver no cadastro, o sistema não separa e passa o atendimento para alguém da loja."
          />
          <Check
            label="Informar ao cliente até quando fica reservado"
            checked={d.showDeadline ?? true}
            onChange={(v) => setD({ ...d, showDeadline: v })}
            hint={
              (d.showDeadline ?? true)
                ? "Ligado: “Separado! … fica reservado até domingo, 19:51.”"
                : "Desligado: “Separado! … fica reservado em seu nome.” (a validade continua valendo internamente)."
            }
          />
          <Check
            label="Lembrar o cliente antes de a reserva vencer"
            checked={d.reminder ?? true}
            onChange={(v) => setD({ ...d, reminder: v })}
            hint="Uma mensagem do tipo “seu produto está separado, consegue passar pra buscar?” algumas horas antes do fim da validade."
          />
          {(d.reminder ?? true) && (
            <Num label="Lembrar quantas horas antes" value={d.reminderHours ?? 3} min={1} max={48} onChange={(v) => setD({ ...d, reminderHours: v })} />
          )}
          <Check
            label="Cancelar o rascunho quando a reserva vencer"
            checked={d.cancelExpiredDrafts ?? true}
            onChange={(v) => setD({ ...d, cancelExpiredDrafts: v })}
            hint="Se a venda não for finalizada até o fim da validade, o rascunho é cancelado no sistema Nive e as peças voltam ao estoque. Venda já finalizada nunca é mexida."
          />
          <p className="card-sub" style={{ margin: 0 }}>
            Quando o cliente não está identificado, a IA pergunta em nome de quem fica a reserva. O sistema procura esse
            nome no cadastro e, se não encontrar, cadastra o cliente novo (nome e telefone) ao lançar o rascunho.
          </p>
        </div>
      </div>
      <SaveBar dirty={!same(d, initial)} onSave={async () => onSettings(await api.saveSettings({ reservation: d }))} />
    </>
  );
}

function AccountsSection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = settings.accounts;
  const [d, setD] = useDraft(initial);
  return (
    <>
      <div className="card">
        <h2 className="card-title">Contas dos clientes</h2>
        <p className="card-sub">
          Cada cliente só consulta o que é dele. Quem chama do telefone que está no cadastro é identificado na hora.
        </p>
        <div className="stack">
          <Check
            label="Responder quanto o cliente tem para pagar, parcelas e itens"
            checked={d.enabled}
            onChange={(v) => setD({ ...d, enabled: v })}
          />
          <div className="field">
            <span className="field-label">Quando o cliente chama de um número que não está no cadastro</span>
            <div className="radio-group" role="radiogroup">
              <label>
                <input
                  type="radio"
                  name="secondFactor"
                  checked={d.secondFactor === "birthdate"}
                  onChange={() => setD({ ...d, secondFactor: "birthdate" })}
                />
                <span>
                  Pedir o CPF <b>e a data de nascimento</b> antes de mostrar valores
                  <br />
                  <small style={{ color: "var(--muted)" }}>Recomendado. Só o CPF não basta: ele aparece em notas e cadastros.</small>
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="secondFactor"
                  checked={d.secondFactor === "restricted"}
                  onChange={() => setD({ ...d, secondFactor: "restricted" })}
                />
                <span>
                  Modo restrito: só dizer que há valores em aberto e oferecer enviar o detalhe para o número do cadastro
                </span>
              </label>
            </div>
          </div>
          <Check label="Mostrar juros e multa calculados" checked={d.showCharges} onChange={(v) => setD({ ...d, showCharges: v })} />
          <div className="callout info">
            O sistema nunca confirma se um CPF está cadastrado, nunca mostra dados de outra pessoa e bloqueia o número
            depois de 3 tentativas erradas. Toda consulta fica registrada em Consumo.
          </div>
        </div>
      </div>
      <SaveBar dirty={!same(d, initial)} onSave={async () => onSettings(await api.saveSettings({ accounts: d }))} />
    </>
  );
}

function PersonalitySection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = settings.personality;
  const [d, setD] = useDraft(initial);
  return (
    <>
      <div className="card">
        <h2 className="card-title">Como a loja fala</h2>
        <div className="stack">
          <div className="grid-2">
            <Text label="Nome da loja" value={d.storeName} onChange={(v) => setD({ ...d, storeName: v })} />
            <label className="field">
              <span>Tom de voz</span>
              <select className="select" value={d.tone} onChange={(e) => setD({ ...d, tone: e.target.value as typeof d.tone })}>
                <option value="formal">Formal</option>
                <option value="proximo">Próximo</option>
                <option value="descontraido">Descontraído</option>
              </select>
            </label>
          </div>
          <Check
            label="Vendedor amigo"
            checked={d.friendlySeller ?? true}
            onChange={(v) => setD({ ...d, friendlySeller: v })}
            hint="Atencioso e sincero: ajuda a escolher, diz os pontos fracos que importam e não pressiona. O tom, o texto abaixo e as regras da loja valem mais."
          />
          <Check
            label="Usar emoji de vez em quando"
            checked={d.emojis}
            onChange={(v) => setD({ ...d, emojis: v })}
            hint="No máximo um por mensagem e, depois dele, pelo menos cinco mensagens da IA sem emoji. Desligado, a IA não usa nenhum."
          />
          <Text
            label="Assinatura (opcional)"
            value={d.signature}
            placeholder="ex.: Equipe Loja Exemplo"
            onChange={(v) => setD({ ...d, signature: v })}
          />
          <Check
            label="Apresentar-se como assistente virtual da loja"
            checked={d.presentAsAssistant}
            onChange={(v) => setD({ ...d, presentAsAssistant: v })}
            hint="Mesmo desligado, se o cliente perguntar se é robô, o sistema não nega e oferece chamar uma pessoa."
          />
        </div>
      </div>
      <div className="card">
        <h2 className="card-title">Contexto e personalidade da IA</h2>
        <label className="field">
          <span>Escreva como você quer que a IA atenda e o que ela precisa saber da loja</span>
          <textarea
            className="textarea"
            rows={9}
            maxLength={3000}
            value={d.context ?? ""}
            placeholder={CONTEXT_PLACEHOLDER}
            onChange={(e) => setD({ ...d, context: e.target.value })}
          />
          <small>
            Ex.: quem é o público, o que a loja vende mais, marcas que você destaca, horário, se entrega, formas de pagamento,
            jeito de falar. As regras de segurança (contas, preços e descontos) continuam valendo. {(d.context ?? "").length}/3000
          </small>
        </label>
      </div>
      <SaveBar dirty={!same(d, initial)} onSave={async () => onSettings(await api.saveSettings({ personality: d }))} />
      <StoreMindCard />
      <LocationCard settings={settings} onSettings={onSettings} />
    </>
  );
}

/** O que a IA entendeu da loja e o que aprendeu com a equipe (o lojista pode apagar). */
function StoreMindCard() {
  const [mind, setMind] = useState<StoreMind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (job: () => Promise<StoreMind>) => {
    setBusy(true);
    setError(null);
    try {
      setMind(await job());
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void run(() => api.getStoreMind()), []);
  const p = mind?.profile;
  const groups: Array<[string, string[]]> = p ? [["Vende", p.vende.length ? [p.vende.join(", ")] : []], ["Como atender", p.atendimento], ["O que não combina", p.cuidados]] : [];
  return (
    <div className="card">
      <h2 className="card-title">
        <IconSpark size={17} /> O que a IA entendeu da sua loja
      </h2>
      <div className="stack">
        {!mind && busy ? (
          <small>Carregando…</small>
        ) : p ? (
          <>
            <strong>{p.ramo}</strong>
            {groups
              .filter(([, items]) => items.length)
              .map(([title, items]) => (
                <div key={title}>
                  <small style={{ color: "var(--muted)" }}>{title}</small>
                  {items.map((x) => (
                    <div key={x}>{x}</div>
                  ))}
                </div>
              ))}
          </>
        ) : (
          <small>Ainda não há um perfil. Ele é montado quando a IA atende, ou agora, se você clicar em Analisar a loja.</small>
        )}
        <small style={{ color: "var(--muted)" }}>
          Vem dos produtos do Nive ERP, das regras e do que você escreveu acima. Se algo estiver errado, corrija no texto, salve e analise de novo.
        </small>
        <div>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api.refreshStoreProfile())}>
            {mind && busy ? "Analisando…" : p ? "Analisar de novo" : "Analisar a loja"}
          </button>
        </div>
        {mind?.lessons.length ? (
          <div>
            <strong>Aprendido com a equipe</strong>
            <ul className="notes">
              {mind.lessons.map((l) => (
                <li key={l.id}>
                  <span>{l.text}</span>
                  <button type="button" className="icon-btn sm" title="Apagar" aria-label={`Apagar: ${l.text}`} disabled={busy} onClick={() => void run(() => api.removeLesson(l.id))}>
                    <IconX size={12} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {error && <small role="alert" style={{ color: "var(--red-text)" }}>{error}</small>}
      </div>
    </div>
  );
}

/** Localização da loja: a IA manda o pino quando o cliente pergunta onde fica; a equipe tem o botão na conversa. */
function LocationCard({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = settings.location ?? { name: "", address: "", latitude: null, longitude: null };
  const [d, setD] = useDraft(initial);
  const [link, setLink] = useState(initial.latitude != null ? `${initial.latitude}, ${initial.longitude}` : "");
  const [checking, setChecking] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const check = async () => {
    const value = link.trim();
    if (!value) {
      setD({ ...d, latitude: null, longitude: null });
      setMsg(null);
      return;
    }
    setChecking(true);
    setMsg(null);
    try {
      const p = await api.resolveLocation(value);
      if (p) {
        setD({ ...d, latitude: Number(p.lat.toFixed(6)), longitude: Number(p.lng.toFixed(6)) });
        setMsg({ ok: true, text: "Localização encontrada. Confira o pino no mapa e salve." });
      } else setMsg({ ok: false, text: "Não achei a localização nesse link. Cole o link do Google Maps ou as coordenadas (ex.: -27.5954, -48.5480)." });
    } catch {
      setMsg({ ok: false, text: "Não foi possível abrir o link agora. Tente colar as coordenadas." });
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      <div className="card location-card">
        <h2 className="card-title">Localização da loja</h2>
        <p className="card-sub" style={{ marginTop: -4, color: "var(--muted)", fontSize: 12.5 }}>
          Quando o cliente perguntar onde fica, a IA responde com o endereço e manda o pino no mapa. Na conversa, o botão de pino envia na hora.
        </p>
        <div className="stack">
          <div className="grid-2">
            <Text label="Nome no pino" value={d.name} placeholder={settings.personality.storeName || "ex.: Loja Exemplo"} onChange={(v) => setD({ ...d, name: v })} />
            <Text label="Endereço" value={d.address} placeholder="ex.: Rua das Flores, 120 - Centro" onChange={(v) => setD({ ...d, address: v })} />
          </div>
          <label className="field">
            <span>Link do Google Maps ou coordenadas</span>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="input"
                value={link}
                placeholder="Cole o link de compartilhar do Google Maps"
                onChange={(e) => setLink(e.target.value)}
                onBlur={() => void check()}
                onKeyDown={(e) => e.key === "Enter" && void check()}
              />
              <button className="btn" onClick={() => void check()} disabled={checking}>
                {checking ? "Conferindo…" : "Conferir"}
              </button>
            </div>
            <small>No Google Maps, abra a loja, toque em Compartilhar e copie o link.</small>
          </label>
          {msg && (
            <span className={`feedback ${msg.ok ? "ok" : "fail"}`} role="status">
              {msg.ok && <IconCheck size={14} />} {msg.text}
            </span>
          )}
          {d.latitude != null && d.longitude != null && <MapPreview lat={d.latitude} lng={d.longitude} width={420} height={180} label={d.name || "Loja"} />}
        </div>
      </div>
      <SaveBar dirty={!same(d, initial)} onSave={async () => onSettings(await api.saveSettings({ location: d }))} />
    </>
  );
}

const newRule = (): StoreRule => ({ id: crypto.randomUUID(), when: "", action: "chamar", instruction: "", active: true });

/** Regras do lojista: "quando o cliente…" → chama a equipe ou a IA atende do jeito dele. */
function RulesSection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const rules = settings.rules ?? [];
  const [d, setD] = useState<StoreRule>(newRule);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = rules.some((r) => r.id === d.id);
  const ready = Boolean(d.when.trim() && (d.action === "chamar" || d.instruction.trim()));
  const save = async (next: StoreRule[]): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      onSettings(await api.saveSettings({ rules: next }));
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="card">
        <h2 className="card-title">{editing ? "Editar regra" : "Nova regra"}</h2>
        <div className="stack">
          <label className="field">
            <span>Quando o cliente…</span>
            <textarea
              className="textarea"
              rows={2}
              maxLength={MAX_RULE_WHEN}
              value={d.when}
              placeholder="ex.: pedir orçamento para festa ou evento"
              onChange={(e) => setD({ ...d, when: e.target.value })}
            />
            <small>Escreva do seu jeito. A IA entende o sentido, mesmo com outras palavras ou por áudio.</small>
          </label>
          <div className="rule-actions" role="radiogroup" aria-label="O que fazer">
            <label className={d.action === "chamar" ? "on" : ""}>
              <input type="radio" name="ruleAction" checked={d.action === "chamar"} onChange={() => setD({ ...d, action: "chamar" })} />
              <IconBell size={18} />
              <span>
                <b>Chamar a equipe</b>
                <small>Avisa no Nive ERP e no celular</small>
              </span>
            </label>
            <label className={d.action === "atender" ? "on" : ""}>
              <input type="radio" name="ruleAction" checked={d.action === "atender"} onChange={() => setD({ ...d, action: "atender" })} />
              <IconSpark size={18} />
              <span>
                <b>A IA atende</b>
                <small>Do jeito que você escrever</small>
              </span>
            </label>
          </div>
          <label className="field">
            <span>{d.action === "chamar" ? "O que dizer ao cliente (opcional)" : "Como a IA deve atender"}</span>
            <textarea
              className="textarea"
              rows={2}
              maxLength={MAX_RULE_INSTRUCTION}
              value={d.instruction}
              placeholder={d.action === "chamar" ? "ex.: diga que um vendedor já vai montar o orçamento" : "ex.: pergunte a data e quantas pessoas antes de sugerir produtos"}
              onChange={(e) => setD({ ...d, instruction: e.target.value })}
            />
          </label>
          <div className="btn-row">
            <button
              className="btn primary"
              disabled={busy || !ready || (!editing && rules.length >= MAX_RULES)}
              onClick={async () => {
                const next = editing ? rules.map((r) => (r.id === d.id ? d : r)) : [...rules, d];
                if (await save(next)) setD(newRule());
              }}
            >
              {busy ? "Salvando…" : editing ? "Salvar regra" : "Adicionar regra"}
            </button>
            {editing && (
              <button className="btn" disabled={busy} onClick={() => setD(newRule())}>
                Cancelar
              </button>
            )}
          </div>
          {!editing && rules.length >= MAX_RULES && <small>Limite de {MAX_RULES} regras. Remova uma para adicionar outra.</small>}
          {error && (
            <span className="feedback fail" role="alert">
              {error}
            </span>
          )}
        </div>
      </div>
      {rules.length > 0 && (
        <div className="card">
          <h2 className="card-title">Suas regras ({rules.length})</h2>
          <ul className="rule-list">
            {rules.map((r) => (
              <li key={r.id} className={r.active ? "" : "off"}>
                {r.action === "chamar" ? <IconBell size={18} /> : <IconSpark size={18} />}
                <div className="rule-text">
                  <b>Quando o cliente {r.when}</b>
                  <small>
                    {r.action === "chamar" ? "Chama a equipe" : "A IA atende"}
                    {r.instruction && ` · ${r.instruction}`}
                  </small>
                </div>
                <label className="switch" title={r.active ? "Regra ligada" : "Regra desligada"}>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={`Regra ligada: ${r.when}`}
                    checked={r.active}
                    disabled={busy}
                    onChange={(e) => void save(rules.map((x) => (x.id === r.id ? { ...x, active: e.target.checked } : x)))}
                  />
                  <span className="switch-track" />
                </label>
                <button className="icon-btn sm" title="Editar" aria-label={`Editar: ${r.when}`} disabled={busy} onClick={() => setD(r)}>
                  <IconPencil size={14} />
                </button>
                <button
                  className="icon-btn sm"
                  title="Remover"
                  aria-label={`Remover: ${r.when}`}
                  disabled={busy}
                  onClick={async () => {
                    if ((await save(rules.filter((x) => x.id !== r.id))) && d.id === r.id) setD(newRule());
                  }}
                >
                  <IconTrash size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** "O perfume da abelhinha" → Atheeri: apelidos que os clientes usam para os produtos. */
function NicknamesSection() {
  const [list, setList] = useState<ProductNickname[]>([]);
  const [apelido, setApelido] = useState("");
  const [termo, setTermo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.listNicknames().then(setList).catch(() => setList([]));
  }, []);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      setList(await api.addNickname(apelido.trim(), termo.trim()));
      setApelido("");
      setTermo("");
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      setBusy(false);
    }
  };
  const sorted = [...list].sort((a, b) => a.apelido.localeCompare(b.apelido, "pt-BR"));
  return (
    <>
      <div className="card">
        <h2 className="card-title">Como os clientes chamam os produtos</h2>
        <p className="card-sub">
          Muita gente pede pelo apelido (“o perfume da abelhinha”, “o azulzinho”, “o do frasco dourado”) ou escreve o nome errado.
          A IA já tenta reconhecer sozinha pelo que sabe do produto e, quando o cliente confirma, guarda o apelido aqui. Você também pode
          cadastrar os que conhece.
        </p>
        <div className="stack">
          <div className="grid-2">
            <Text label="Apelido" value={apelido} placeholder="ex.: abelhinha" onChange={setApelido} />
            <Text label="Nome do produto no sistema" value={termo} placeholder="ex.: Atheeri" onChange={setTermo} hint="Pode ser só a parte do nome que identifica o produto." />
          </div>
          <div className="btn-row">
            <button className="btn primary sm" disabled={busy || !apelido.trim() || !termo.trim()} onClick={() => void add()}>
              Adicionar apelido
            </button>
          </div>
          {error && <small style={{ color: "var(--red-text)" }}>{error}</small>}
        </div>
      </div>
      <div className="card">
        <h2 className="card-title">Apelidos conhecidos ({list.length})</h2>
        {sorted.length ? (
          <ul className="notes">
            {sorted.map((n) => (
              <li key={n.apelido}>
                <span>
                  <b>“{n.apelido}”</b> → {n.termo}
                  {n.origem === "ia" && <small style={{ color: "var(--muted)" }}> · {n.confirmado ? "aprendido numa conversa" : "sem confirmação: a IA não usa"}</small>}
                </span>
                <button
                  className="icon-btn sm"
                  aria-label={`Remover: ${n.apelido}`}
                  title="Remover"
                  onClick={() => void api.removeNickname(n.apelido).then(setList)}
                >
                  <IconX size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="card-sub" style={{ margin: 0 }}>Nenhum ainda. Os que a IA aprender nas conversas aparecem aqui.</p>
        )}
      </div>
    </>
  );
}

function AudioSection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = settings.audio;
  const [d, setD] = useDraft(initial);
  return (
    <>
      <div className="card">
        <h2 className="card-title">Mensagens de áudio</h2>
        <div className="stack">
          <Check
            label="Transcrever áudios recebidos e responder com IA"
            checked={d.transcribe}
            onChange={(v) => setD({ ...d, transcribe: v })}
            hint="A transcrição aparece embaixo do áudio para você conferir. O custo sai da mesma chave da OpenAI."
          />
          <div className="grid-3">
            <Num
              label="Duração máxima para resposta automática (s)"
              value={d.maxSeconds}
              min={5}
              onChange={(v) => setD({ ...d, maxSeconds: v })}
              hint="Áudios mais longos passam para você."
            />
          </div>
        </div>
      </div>
      <SaveBar dirty={!same(d, initial)} onSave={async () => onSettings(await api.saveSettings({ audio: d }))} />
    </>
  );
}

function AppSection({ settings, onSettings }: Pick<Props, "settings" | "onSettings">) {
  const initial = settings.app;
  const [d, setD] = useDraft(initial);
  const [version, setVersion] = useState("");
  useEffect(() => {
    void api.getAppInfo().then((i) => setVersion(i.version));
  }, []);
  const update = useUpdateState();
  const [checking, setChecking] = useState(false);
  const [checkedNow, setCheckedNow] = useState(false);
  const updateBusy = checking || update?.status === "checking";
  const updateText = !update
    ? ""
    : update.status === "downloading"
      ? `Baixando a versão ${update.version}… ${update.percent ?? 0}%`
      : update.status === "ready"
        ? `Versão ${update.version} pronta: clique em Atualizar agora no topo da tela.`
        : update.status === "manual"
          ? `Versão ${update.version} disponível: clique em Baixar no topo da tela.`
          : !checkedNow
            ? ""
            : update.status === "none"
              ? "Você já está na versão mais nova."
              : update.status === "error"
                ? (update.message ?? "Não foi possível verificar agora.")
                : "";
  return (
    <>
      <div className="card">
        <h2 className="card-title">Programa</h2>
        <div className="stack">
          <Check
            label="Iniciar junto com o computador"
            checked={d.launchAtLogin}
            onChange={(v) => setD({ ...d, launchAtLogin: v })}
            hint="O programa abre minimizado ao lado do relógio e já começa a atender."
          />
          <div className="grid-2">
            <label className="field">
              <span>Notificações</span>
              <select
                className="select"
                value={d.notify}
                onChange={(e) => setD({ ...d, notify: e.target.value as typeof d.notify })}
              >
                <option value="humano">Só conversas que precisam de mim</option>
                <option value="todas">Todas as mensagens</option>
                <option value="nenhuma">Nenhuma</option>
              </select>
            </label>
            <Text
              label="Seu nome (aparece nas respostas pelo app)"
              value={d.operatorName}
              onChange={(v) => setD({ ...d, operatorName: v })}
            />
          </div>
          <Check label="Tocar som nas notificações" checked={d.sound} onChange={(v) => setD({ ...d, sound: v })} />
          <Text
            label="Seu celular pessoal para alertas (opcional)"
            value={d.ownerAlertNumber}
            placeholder="5548999990000"
            hint="Se o atendimento parar por um motivo que não seja o WhatsApp (ex.: IA sem crédito), avisamos neste número."
            onChange={(v) => setD({ ...d, ownerAlertNumber: v.replace(/[^\d]/g, "") })}
          />
          <Check
            label="Resumo do dia"
            checked={d.dailySummary ?? true}
            onChange={(v) => setD({ ...d, dailySummary: v })}
            hint="No fim do dia, um resumo com conversas, reservas e o que ficou sem resposta. Aparece como notificação e, se você informou o celular acima, também chega no seu WhatsApp."
          />
          {(d.dailySummary ?? true) && (
            <Num label="Horário do resumo (hora)" value={d.dailySummaryHour ?? 19} min={0} max={23} onChange={(v) => setD({ ...d, dailySummaryHour: v })} />
          )}
        </div>
      </div>
      <SaveBar dirty={!same(d, initial)} onSave={async () => onSettings(await api.saveSettings({ app: d }))} />
      <div className="btn-row" style={{ marginTop: 20 }}>
        {version && <span className="card-sub" style={{ margin: 0 }}>Nive Atende versão {version}</span>}
        <button
          className="btn"
          disabled={updateBusy || update?.status === "downloading"}
          onClick={async () => {
            setChecking(true);
            try {
              await api.checkForUpdate();
              setCheckedNow(true);
            } finally {
              setChecking(false);
            }
          }}
        >
          {updateBusy ? "Verificando…" : "Verificar atualização"}
        </button>
        <button className="btn" onClick={() => void api.openLogs()}>
          Abrir registros (para suporte)
        </button>
      </div>
      {updateText && (
        <p className="card-sub" role="status" style={{ marginTop: 8 }}>
          {updateText}
        </p>
      )}
      <p className="card-sub" style={{ marginTop: 8 }}>
        O programa procura versão nova sozinho ao abrir e a cada 4 horas, e avisa no topo da tela quando houver.
      </p>
    </>
  );
}

export function SettingsPage(props: Props) {
  const { section, onSection, settings, onSettings, onConnectWhatsapp } = props;
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Seções de ajustes">
        <h2>
          <IconGear size={20} />
          Ajustes
        </h2>
        {SECTIONS.map((s) => (
          <button key={s.id} aria-current={section === s.id ? "true" : undefined} onClick={() => onSection(s.id)}>
            {s.icon}
            {s.label}
          </button>
        ))}
      </nav>
      <div className="page">
        <div className="page-pad settings-grid">
          {section === "conexoes" && (
            <ConnectionsSection settings={settings} onSettings={onSettings} onConnectWhatsapp={onConnectWhatsapp} />
          )}
          {section === "ia" && <AiSection settings={settings} onSettings={onSettings} />}
          {section === "atendimento" && <AttendanceSection settings={settings} onSettings={onSettings} />}
          {section === "regras" && <RulesSection settings={settings} onSettings={onSettings} />}
          {section === "reserva" && <ReservationSection settings={settings} onSettings={onSettings} />}
          {section === "contas" && <AccountsSection settings={settings} onSettings={onSettings} />}
          {section === "personalidade" && <PersonalitySection settings={settings} onSettings={onSettings} />}
          {section === "apelidos" && <NicknamesSection />}
          {section === "audio" && <AudioSection settings={settings} onSettings={onSettings} />}
          {section === "app" && <AppSection settings={settings} onSettings={onSettings} />}
        </div>
      </div>
    </div>
  );
}

