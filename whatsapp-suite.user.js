// ==UserScript==
// @name         WhatsApp Web - Reescrever (Gaspar)
// @namespace    gaspar.rad
// @version      1.18.1
// @description  Reescreve o rascunho com Gemini usando o contexto da conversa (Alt+R) e transcreve áudios com botão em cada mensagem (Alt+T = último tocado). Também: barra de conversas ajustável (largura/zoom/ocultar), limpeza de botões, fixados ilimitados, esconder elementos e privacidade com opções separadas: invisível, digitando, gravando, leitura e desfoque (Alt+S). Nunca envia sozinho.
// @match        https://web.whatsapp.com/*
// @updateURL    https://raw.githubusercontent.com/Gaspar-Radio/pacs-plus/main/whatsapp-suite.user.js
// @downloadURL  https://raw.githubusercontent.com/Gaspar-Radio/pacs-plus/main/whatsapp-suite.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @grant        GM_addValueChangeListener
// @connect      generativelanguage.googleapis.com
// @connect      outlook.live.com
// @connect      outlook.office365.com
// @connect      outlook.office.com
// @connect      calendar.google.com
// @connect      docs.google.com
// @connect      supabase.co
// @connect      googleusercontent.com
// @connect      *
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  // =====================================================================
  // 1. CAPTURA DE ÁUDIO (roda antes do WhatsApp carregar)
  // Ao dar play, o WhatsApp descriptografa o áudio e cria um "blob" local.
  // Associamos esse blob à mensagem (balão) em que você clicou.
  // =====================================================================
  const urlBlobs = new Map();          // blob: URL -> Blob de áudio
  const audios = new Map();            // id da mensagem -> {blob, at, transcript, model, summary, busy}
  let lastAudioId = null;              // último áudio tocado (para Alt+T)
  let lastClick = { id: null, at: 0 }; // último balão clicado

  document.addEventListener('pointerdown', e => {
    const row = e.target && e.target.closest && e.target.closest('#main [data-id]');
    if (row && !(e.target.closest('.gz-tr'))) lastClick = { id: row.getAttribute('data-id'), at: Date.now() };
  }, true);

  function registerAudio(blob, viaPlay) {
    // já conhecido?
    for (const [id, a] of audios) if (a.blob === blob) { lastAudioId = id; return; }
    const recent = lastClick.id && Date.now() - lastClick.at < (viaPlay ? 6000 : 4000);
    const id = recent ? lastClick.id : 'audio_' + Date.now();
    const prev = audios.get(id);
    if (prev && prev.blob === blob) { lastAudioId = id; return; }
    // v1.13: balão que já mostra uma transcrição salva só ganha o áudio (para o “Refazer”); não perde o texto
    if (prev && !prev.blob && prev.transcript) { prev.blob = blob; lastAudioId = id; setTimeout(() => { bump(id); showAudioChip(); }, 0); return; }
    audios.set(id, { blob, at: Date.now(), transcript: null });
    lastAudioId = id;
    setTimeout(() => { decorateAll(); showAudioChip(); }, 0);
  }

  try {
    const W = unsafeWindow;
    const origCreate = W.URL.createObjectURL;
    W.URL.createObjectURL = function (obj) {
      const url = origCreate.apply(this, arguments);
      try {
        if (obj && typeof obj.type === 'string' && obj.type.startsWith('audio') && obj.size > 1000) {
          urlBlobs.set(url, obj);
          if (urlBlobs.size > 80) urlBlobs.delete(urlBlobs.keys().next().value);
          // só registra aqui se veio logo após um clique (o play abaixo confirma/corrige)
          if (Date.now() - lastClick.at < 4000) registerAudio(obj, false);
        }
      } catch (_) {}
      return url;
    };
    const origPlay = W.HTMLMediaElement.prototype.play;
    W.HTMLMediaElement.prototype.play = function () {
      try {
        const b = urlBlobs.get(this.currentSrc || this.src);
        if (b) registerAudio(b, true);
      } catch (_) {}
      return origPlay.apply(this, arguments);
    };
  } catch (e) { console.warn('[Reescrever] hook de áudio falhou', e); }

  // =====================================================================
  // 2. CONFIG E PROMPTS
  // =====================================================================
  // v1.9 (12/11/2026): Gemini 4 Hydrogen (sucessor do Flash) como padrão; reserva 3.8 → 3.6 Flash.
  // Raciocínio sempre em "low": o padrão do Hydrogen é "high" (lento demais para reescrever/transcrever).
  // v1.15 (18/12/2026): texto (reescrever, responder, resumir) pelo Gemini Helium (id gemini-helium, sem o "4"), lançado pelo Google
  // em 18/12/2026 como sucessor do Hydrogen, ao mesmo preço. Raciocínio continua em "low" (o padrão do Helium também é "high").
  // O Hydrogen fica como reserva do texto e continua sendo a 2ª opção do áudio (MODEL_AUDIO): ali ele já foi conferido com áudio real.
  const MODEL_MAIN = 'gemini-helium', MODEL_AUDIO = 'gemini-4-hydrogen', MODEL_ALT = 'gemini-3.6-flash'; // v1.12.1: o 3.8 Flash saiu (custo)
  const MODELS = [MODEL_MAIN, MODEL_AUDIO, MODEL_ALT];
  // v1.14 (11/12/2026): áudio → texto pelo Gemini Transcribe 1 (modelo só de transcrição, lançado em 10/12/2026).
  // O Hydrogen continua em tudo que é texto (reescrever, responder, resumir) e fica como 2ª opção do áudio:
  // botão "↻ Refazer com Gemini 4 Hydrogen (comparar)" e reserva automática se o Transcribe falhar.
  // O Transcribe não aceita instruções: só idioma (pt-BR), modo "smart" (tira vícios de fala e pontua) e lista de termos.
  const MODEL_TR = 'gemini-transcribe-1';
  const TR_VOCAB_DEF = ['Doppler', 'ultrassom', 'ultrassonografia', 'tomografia', 'angiotomografia', 'transvaginal', 'obstétrico', 'morfológico',
    'tireoide', 'próstata', 'abdome total', 'abdome superior', 'aparelho urinário', 'bolsa escrotal', 'partes moles', 'membro inferior', 'membro superior',
    'carótidas e vertebrais', 'safena magna', 'safena parva', 'trombose venosa profunda', 'esteatose', 'colelitíase', 'nefrolitíase', 'hidronefrose', 'linfonodomegalia',
    'TI-RADS', 'BI-RADS', 'LI-RADS', 'PI-RADS', 'O-RADS', 'Bosniak', 'laudo', 'encaixe', 'contraste', 'creatinina', 'PACS', 'SPDATA', 'e-SUS', 'regulação',
    'HAMC', 'LADI', 'IPSEMG', 'CASSI', 'Unimed', 'SERPRAM', 'SUS', 'Prefeitura', 'PSF'];
  const trVocab = () => { const t = String(GM_getValue('tr_vocab', '') || '').trim(); return (t ? t.split(/[\n;]+/) : TR_VOCAB_DEF).map(x => x.trim()).filter(x => x.length >= 2 && x.length <= 80).slice(0, 1000); };
  const modelName = m => /transcribe/.test(m || '') ? 'Gemini Transcribe 1' : /helium/.test(m || '') ? 'Gemini Helium' : /hydrogen/.test(m || '') ? 'Gemini 4 Hydrogen' : /3\.8/.test(m || '') ? 'Gemini 3.8 Flash' : /3\.6/.test(m || '') ? 'Gemini 3.6 Flash' : (m || 'Gemini');
  const N_CONTEXTO = 10;

  const BASE = `Você reescreve mensagens de WhatsApp do Dr. Gabriel Gaspar, médico radiologista brasileiro (US, Doppler, TC), que conversa principalmente com colegas médicos.
Regras obrigatórias:
- Responda SOMENTE com o texto final pronto para enviar. Sem aspas, sem comentários, sem alternativas, sem explicações.
- Português do Brasil.
- Reescreva apenas o RASCUNHO. O CONTEXTO (quando houver) serve só para entender o assunto, o interlocutor e o tom: não responda às mensagens do contexto além do que o rascunho já responde e não acrescente informações vindas dele.
- Preserve integralmente o sentido e todos os dados do rascunho: números, medidas, unidades, datas, horários, nomes, lateralidade e segmentos anatômicos.
- Nunca invente achados, medidas, diagnósticos, condutas ou informações.
- Não acrescente saudações, despedidas ou assinatura que não existam no rascunho.
- Mantenha extensão próxima do original, salvo instrução em contrário.
- Estilo WhatsApp: frases diretas, quebras de linha quando ajudarem; sem títulos/markdown. Use *negrito* só se já existir no rascunho.`;

  const N_CONVERSA = 30;
  const RESP_BASE = `Você redige mensagens de WhatsApp em nome do Dr. Gabriel Gaspar, médico radiologista brasileiro (US, Doppler, TC), responsável técnico do serviço de imagem, que conversa com colegas médicos, técnicos, recepção, gestão hospitalar e pacientes.
Regras obrigatórias:
- Responda SOMENTE com o texto da mensagem pronta para enviar. Sem aspas, sem comentários, sem alternativas.
- Português do Brasil, natural, como ele mesmo escreveria no WhatsApp: direto, cordial, sem rebuscamento.
- Baseie-se apenas na conversa fornecida (incluindo áudios transcritos). Não invente fatos, horários, datas, compromissos, condutas, achados ou decisões.
- Se a resposta depender de algo que só o Dr. sabe (horário, decisão, dado), deixe um marcador entre colchetes para ele completar, ex.: [horário].
- Diferencie achado de hipótese diagnóstica quando falar de exames.
- Não repita tudo o que a pessoa disse; responda ao que precisa de resposta.
- Sem markdown nem títulos.`;

  const TONS = [
    { k: '1', nome: 'Médico-técnico', desc: 'para colega', inst: 'Tom técnico e cordial, para colega médico, terminologia precisa.' },
    { k: '2', nome: 'Curto e direto', desc: '1–2 frases', inst: 'Bem curta e direta, no máximo 2 frases.' },
    { k: '3', nome: 'Formal / cordial', desc: 'direção, gestão', inst: 'Tom formal, cordial e institucional (direção hospitalar, gestão, Prefeitura, convênio).' },
    { k: '4', nome: 'Para paciente', desc: 'linguagem leiga', inst: 'Linguagem simples e acolhedora para paciente leigo, sem jargão e sem alarmismo.' },
    { k: '5', nome: 'Eu digo o quê…', desc: 'você dá a ideia', inst: null },
    { k: '6', nome: 'Familiar / amigável', desc: 'esposa, mãe, irmã, amigos', fam: true,
      inst: 'Tom familiar, leve e carinhoso, do jeito que ele fala com a família e amigos próximos. Nada técnico, nada formal.' },
  ];

  // v1.9 — respostas para família e amigos (sem tom de médico). O estilo pessoal fica só no navegador/Supabase (fam_style), nunca no código.
  const FAM_BASE = `Você escreve mensagens de WhatsApp em nome do Gabriel para familiares e amigos próximos (esposa, mãe, irmã, amigos).
Regras obrigatórias:
- Responda SOMENTE com o texto da mensagem pronta para enviar. Sem aspas, sem comentários, sem alternativas.
- Português do Brasil, informal e natural, como numa conversa de família: frases curtas, simples e diretas.
- Proibido: tom profissional ou de médico, linguagem rebuscada, termos técnicos, "prezado", "atenciosamente", "fico à disposição", "conforme", "contudo", "portanto".
- Tamanho proporcional à conversa: se a mensagem recebida é curta, a resposta é curta (muitas vezes 1 linha).
- Sem saudação ou despedida que ele não usaria; emoji no máximo 1, e só se combinar com o momento.
- Baseie-se apenas na conversa. Não invente fatos, horários, valores, compromissos ou promessas; se faltar algo que só ele sabe, use [colchetes].
- Não repita o que a pessoa disse. Sem markdown.`;
  const FAM_STYLE_DEF = 'Frases curtas, linguagem do dia a dia, carinhoso sem exagero. Pouca pontuação, pode abreviar (vc, tb, pra, hj). Riso como "kkk" quando couber. Emojis raros.';
  const famStyle = () => (GM_getValue('fam_style', '') || '').trim() || FAM_STYLE_DEF;
  const famSystem = () => FAM_BASE + '\n\nJEITO DE ESCREVER DO GABRIEL (siga de perto; escolha a parte que vale para a pessoa desta conversa):\n' + famStyle();
  let fam = false; // tom familiar escolhido no pedido em andamento
  const toneOf = chat => (GM_getValue('tone_by_chat', {}) || {})[chat] || '';
  const setTone = (chat, k) => { if (!chat) return; const m = GM_getValue('tone_by_chat', {}) || {}; m[chat] = k; GM_setValue('tone_by_chat', m); };

  const TRANSCRICAO = `Transcreva fielmente este áudio de WhatsApp em português do Brasil.
- Texto corrido, com pontuação e parágrafos curtos; sem comentários, sem cabeçalho.
- Preserve termos médicos, nomes de exames, medidas, números, nomes próprios e lateralidade exatamente como falados.
- Remova apenas vícios de fala óbvios ("é...", "né né"), sem alterar o conteúdo.
- Trechos incompreensíveis: [inaudível]. Não invente nada.`;

  const MODOS = [
    { k: '1', nome: 'Médico-técnico', desc: 'para colega médico',
      inst: 'Reescreva para um colega médico, com terminologia médica e radiológica precisa e natural (ex.: "sem sinais de", "aspecto sugestivo de", "achado inespecífico", "a critério clínico", "sugiro correlação clínico-laboratorial", "controle evolutivo"). Diferencie claramente achado de hipótese diagnóstica. Tom cordial, objetivo e profissional, sem rebuscamento.' },
    { k: '2', nome: 'Só corrigir', desc: 'gramática e pontuação',
      inst: 'Corrija apenas ortografia, gramática, acentuação, concordância e pontuação. Não altere estilo nem troque palavras além do estritamente necessário.' },
    { k: '3', nome: 'Mais conciso', desc: 'enxugar',
      inst: 'Deixe mais curto e direto, removendo redundâncias e rodeios, mantendo toda a informação clínica.' },
    { k: '4', nome: 'Formal / cordial', desc: 'direção, gestão, convênio',
      inst: 'Reescreva em tom formal, cordial e institucional, adequado a direção hospitalar, Secretaria de Saúde, regulação ou convênio.' },
    { k: '5', nome: 'Para paciente', desc: 'linguagem leiga',
      inst: 'Reescreva para paciente leigo: linguagem simples e acolhedora, sem jargão, sem alarmismo e sem antecipar diagnóstico que não esteja no texto. Quando pertinente, oriente levar o resultado ao médico solicitante.' },
    { k: '6', nome: 'Instrução livre…', desc: 'você escreve o pedido', inst: null },
    { k: '7', nome: 'Familiar / amigável', desc: 'família e amigos', fam: true,
      inst: 'Reescreva do jeito que ele fala com a família e amigos próximos: leve, simples e carinhoso, sem nada técnico ou formal. Mantenha o que ele quis dizer e todos os dados (nomes, valores, horários).' },
  ];

  // =====================================================================
  // 3. ESTILO
  // =====================================================================
  GM_addStyle(`
    #gz-fab{position:fixed;right:22px;bottom:78px;z-index:99999;width:38px;height:38px;border-radius:50%;
      border:none;background:#00a884;color:#fff;font-size:18px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35);opacity:.85}
    #gz-fab:hover{opacity:1}
    #gz-panel,.gz-toast{position:fixed;right:22px;bottom:158px;z-index:100000;width:460px;max-width:calc(100vw - 32px);
      background:#1f2c33;color:#e9edef;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.5);
      font:14px/1.4 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;padding:12px;box-sizing:border-box}
    .gz-toast{width:auto;max-width:420px;font-size:13px}
    #gz-pacs{position:fixed;right:22px;top:18px;z-index:100001;display:flex;flex-direction:column;gap:8px;width:360px;max-width:calc(100vw - 32px)}
    .gz-pacs-c{background:#1f2c33;color:#e9edef;border-left:4px solid #f59e0b;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.5);padding:10px 12px;font-size:13px;line-height:1.35;white-space:pre-wrap;cursor:pointer}
    .gz-pacs-c b{display:block;font-size:11px;color:#f59e0b;letter-spacing:.04em;margin-bottom:3px}
    .gz-pacs-c small{display:block;margin-top:4px;color:#8696a0;font-size:11px}
    .gz-pacs-row{box-shadow:inset 4px 0 0 #f59e0b}
    #gz-pend{background:#1f2c33;color:#e9edef;border-left:4px solid #00a884;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.5);padding:8px 10px;font:13px -apple-system,Segoe UI,Roboto,Arial,sans-serif;line-height:1.35;max-height:60vh;overflow:auto}
    #gz-pend .gz-pend-h{display:flex;align-items:center;gap:6px}
    #gz-pend .gz-pend-h b{font-size:12px;color:#00a884;letter-spacing:.02em}
    #gz-pend .gz-sp{flex:1}
    #gz-pend .gz-pend-i{border-top:1px solid rgba(134,150,160,.25);margin-top:7px;padding-top:6px}
    #gz-pend .gz-pend-i b{display:block;font-size:11px;color:#f59e0b}
    #gz-pend .gz-pend-t{white-space:pre-wrap;word-break:break-word;margin:2px 0 4px}
    #gz-pend .gz-pend-a{display:flex;align-items:center;gap:6px}
    #gz-pend small{color:#8696a0;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px}
    #gz-pend .gz-pend-b{background:#2a3942;color:#e9edef;border:1px solid #3b4a54;border-radius:6px;padding:2px 8px;font:inherit;font-size:12px;cursor:pointer}
    #gz-pend .gz-pend-b.pri{background:#00a884;border-color:#00a884;color:#0b141a;font-weight:600}
    #gz-pend .gz-pend-w{margin-top:7px;color:#f59e0b;font-size:11.5px}
    #gz-panel .gz-h{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:600}
    #gz-panel .gz-sub{font-weight:400;font-size:12px;color:#8696a0}
    #gz-panel .gz-x{background:none;border:none;color:#8696a0;font-size:18px;cursor:pointer}
    #gz-panel .gz-modes{display:grid;grid-template-columns:1fr 1fr;gap:6px}
    #gz-panel .gz-m{text-align:left;background:#2a3942;border:1px solid #33444d;color:#e9edef;border-radius:8px;padding:7px 9px;cursor:pointer}
    #gz-panel .gz-m:hover{border-color:#00a884}
    #gz-panel .gz-m b{color:#00a884;margin-right:4px}
    #gz-panel .gz-m small{display:block;color:#8696a0;font-size:11px}
    #gz-panel textarea{width:100%;box-sizing:border-box;min-height:120px;max-height:62vh;resize:vertical;overflow-y:auto;background:#111b21;color:#e9edef;
      border:1px solid #33444d;border-radius:8px;padding:8px;font-size:14px;line-height:1.45;font-family:inherit}
    #gz-panel .gz-orig{font-size:12px;color:#8696a0;max-height:60px;overflow:auto;margin:6px 0;white-space:pre-wrap;border-left:2px solid #33444d;padding-left:8px}
    #gz-panel .gz-row{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}
    #gz-panel .gz-b{flex:1;background:#2a3942;border:1px solid #33444d;color:#e9edef;border-radius:8px;padding:7px;cursor:pointer;font-size:13px}
    #gz-panel .gz-b.pri{background:#00a884;border-color:#00a884;color:#111b21;font-weight:600}
    #gz-panel .gz-msg{font-size:13px;color:#8696a0;padding:6px 0}
    #gz-panel .gz-err{color:#f15c6d;white-space:pre-wrap}
    #gz-panel .gz-ctx{display:flex;align-items:center;gap:6px;font-size:12px;color:#8696a0;margin-top:8px;cursor:pointer;user-select:none}
    #gz-chip{position:fixed;right:70px;bottom:80px;z-index:99999;background:#1f2c33;color:#e9edef;border:1px solid #00a884;
      border-radius:18px;padding:7px 12px;font:13px -apple-system,Segoe UI,Roboto,Arial,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35)}
    #gz-chip:hover{background:#2a3942}
    .gz-tr{display:block;flex-basis:100%;box-sizing:border-box;max-width:min(560px,75%);margin:2px 16px 8px 16px;padding:6px 10px;
      background:rgba(0,168,132,.12);border-left:3px solid #00a884;border-radius:6px;font:13.5px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif;
      color:inherit;white-space:pre-wrap;user-select:text}
    .gz-tr.out{margin-left:auto}
    .gz-tr .gz-tr-h{font-size:11.5px;opacity:.75;margin-bottom:3px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
    .gz-tr button{background:none;border:none;color:#00a884;cursor:pointer;font-size:12px;padding:0;text-decoration:underline}
    .gz-tr .gz-tr-sum{margin-top:6px;padding-top:6px;border-top:1px dashed rgba(134,150,160,.5)}
    .gz-tr-btn{display:inline-block;flex-basis:100%;margin:2px 16px 6px 16px;background:#1f2c33;color:#e9edef;border:1px solid #00a884;
      border-radius:14px;padding:3px 10px;font:12px -apple-system,Segoe UI,Roboto,Arial,sans-serif;cursor:pointer;width:max-content}
    .gz-tr-btn.out{margin-left:auto}
  `);

  // =====================================================================
  // 4. UTILITÁRIOS
  // =====================================================================
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = t => (t || '').replace(/\p{Extended_Pictographic}|️|‍/gu, '').replace(/\s+/g, ' ').trim();

  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v;
      else if (k === 'cls') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    kids.flat().forEach(c => c != null && e.append(c));
    e.setAttribute('translate', 'no'); e.classList.add('notranslate');
    return e;
  }

  function getComposer() {
    const ae = document.activeElement;
    if (ae && ae.isContentEditable && ae.closest('footer')) return ae;
    return document.querySelector('#main footer [contenteditable="true"]');
  }

  function getKey() {
    let k = GM_getValue('gemini_key', '');
    if (!k) {
      k = (prompt('Cole sua chave da API Gemini (fica salva só neste navegador):') || '').trim();
      if (k) GM_setValue('gemini_key', k);
    }
    return k;
  }
  GM_registerMenuCommand('Definir/alterar chave Gemini', () => {
    const k = (prompt('Nova chave da API Gemini:', '') || '').trim();
    if (k) { GM_setValue('gemini_key', k); alert('Chave salva.'); }
  });

  function toast(t, ms = 2600) {
    if (!document.body) return;
    const d = el('div', { cls: 'gz-toast', text: t });
    document.body.append(d);
    setTimeout(() => d.remove(), ms);
  }

  function copy(t) { navigator.clipboard.writeText(t).then(() => toast('Copiado.'), () => toast('Não consegui copiar.')); }

  // =====================================================================
  // 5. CONTEXTO DA CONVERSA (últimas N mensagens)
  // =====================================================================
  function msgRows() {
    return [...document.querySelectorAll('#main [data-id]')].filter(r => !r.parentElement.closest('[data-id]'));
  }

  function getContext(n = N_CONTEXTO) {
    const linhas = [];
    for (const r of msgRows().slice(-n)) {
      const id = r.getAttribute('data-id') || '';
      const out = id.startsWith('true_');
      let who = out ? 'Eu (Dr. Gaspar)' : 'Interlocutor';
      const pre = r.querySelector('[data-pre-plain-text]');
      if (pre && !out) {
        const m = (pre.getAttribute('data-pre-plain-text') || '').match(/\]\s*([^:]+):/);
        if (m) who = m[1].trim();
      }
      let txt = '';
      const a = audios.get(id);
      if (a && a.transcript) txt = '[áudio transcrito] ' + a.transcript;
      else {
        const t = r.querySelector('.selectable-text') || pre;
        txt = t ? (t.innerText || '').trim() : '';
        if (!txt) txt = r.querySelector('audio, [data-icon*="ptt"], [data-icon*="audio"], [aria-label*="eproduzir"], [aria-label*="lay"]') ? '[áudio sem transcrição]' : '[mídia]';
      }
      if (txt.length > 600) txt = txt.slice(0, 600) + '…';
      linhas.push(`${who}: ${txt}`);
    }
    return linhas.join('\n');
  }

  // =====================================================================
  // 6. CAPTURA DO RASCUNHO E SUBSTITUIÇÃO
  // O editor do WhatsApp só "enxerga" a seleção alguns milissegundos depois;
  // por isso selecionamos, esperamos, colamos e conferimos o resultado.
  // =====================================================================
  let ctx = null; // {comp, range, scope, text, contexto}

  function capture() {
    const comp = getComposer();
    if (!comp) return null;
    const sel = window.getSelection();
    let c;
    if (sel.rangeCount && !sel.isCollapsed && comp.contains(sel.anchorNode) && comp.contains(sel.focusNode)) {
      c = { comp, range: sel.getRangeAt(0).cloneRange(), scope: 'sel', text: sel.toString().trim() };
    } else {
      c = { comp, range: null, scope: 'all', text: (comp.innerText || '').trim() };
    }
    try { c.contexto = getContext(); } catch (_) { c.contexto = ''; }
    return c;
  }

  function pasteInto(comp, text) {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    comp.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }

  async function replaceText(c, newText) {
    const comp = c.comp && c.comp.isConnected ? c.comp : getComposer();
    if (!comp) { copy(newText); return false; }
    const sel = window.getSelection();
    const selectAll = () => { const r = document.createRange(); r.selectNodeContents(comp); sel.removeAllRanges(); sel.addRange(r); };
    const partial = c.scope === 'sel' && c.range && c.range.startContainer.isConnected && c.range.endContainer.isConnected;
    const alvo = norm(newText);
    const ok = () => partial ? norm(comp.innerText).includes(alvo) : norm(comp.innerText) === alvo;

    comp.focus(); await sleep(40);
    if (partial) { sel.removeAllRanges(); sel.addRange(c.range); } else selectAll();
    await sleep(90);
    pasteInto(comp, newText);
    await sleep(180);
    if (ok()) return true;

    if (!partial) {
      // tentativa 2: apaga tudo e cola de novo
      selectAll(); await sleep(90);
      document.execCommand('delete'); await sleep(90);
      pasteInto(comp, newText); await sleep(180);
      if (ok()) return true;
      // tentativa 3: digitação simulada
      selectAll(); await sleep(90);
      document.execCommand('insertText', false, newText); await sleep(180);
      if (ok()) return true;
      selectAll();
    } else {
      sel.removeAllRanges(); sel.addRange(c.range);
    }
    // plano B seguro: deixa selecionado e copiado
    try { await navigator.clipboard.writeText(newText); } catch (_) {}
    toast('Não consegui trocar sozinho. O texto novo foi copiado e o trecho está selecionado: aperte Ctrl+V (Mac: Cmd+V).', 7000);
    return false;
  }

  // =====================================================================
  // 7. GEMINI
  // =====================================================================
  // Caminho 1 (preferido): função ia-proxy do Supabase — a chave do Google fica só nos Secrets do projeto.
  // Caminho 2 (reserva): chave Gemini guardada neste navegador.
  const usaNuvem = () => { const sb = getSb(); return !!(sb && sb.refresh) && !GM_getValue('ia_direct', false); };

  function gemini(system, parts, cb, opts) {
    const o = (opts && typeof opts === 'object') ? opts : {};
    if (!usaNuvem()) return geminiDirect(system, parts, cb, o.modelo);
    geminiNuvem(system, parts, o.modelo || MODEL_MAIN).then(
      r => cb(null, r.texto, r.modelo),
      e => {
        if (GM_getValue('gemini_key', '')) return geminiDirect(system, parts, cb, o.modelo); // reserva silenciosa
        cb('IA pela nuvem: ' + (e && e.message || e));
      });
  }

  async function geminiNuvem(system, parts, modelo) {
    const tok = await sbToken();
    const sb = getSb();
    const r = await new Promise(res => GM_xmlhttpRequest({
      method: 'POST', url: sb.url.replace(/\/+$/, '') + '/functions/v1/ia-proxy', timeout: 140000,
      headers: { 'Content-Type': 'application/json', apikey: sb.key, Authorization: 'Bearer ' + tok },
      data: JSON.stringify({ acao: 'gemini', modelo, system, parts, generationConfig: { temperature: 0.2, thinkingConfig: { thinkingLevel: 'low' } } }),
      onload: x => { let j = null; try { j = JSON.parse(x.responseText); } catch (_) {} res({ status: x.status, json: j }); },
      onerror: () => res({ status: 0, json: null }), ontimeout: () => res({ status: -1, json: null }),
    }));
    if (r.status === 0) throw new Error('falha de rede');
    if (r.status === -1) throw new Error('tempo esgotado');
    const d = r.json || {};
    if (r.status < 200 || r.status >= 300 || !d.texto) throw new Error(`${r.status} ${String(d.detalhe || d.erro || 'sem resposta').slice(0, 200)}`);
    return { texto: String(d.texto).trim(), modelo: d.modelo || modelo };
  }

  function geminiDirect(system, parts, cb, modelo, i = 0, semThink = false) {
    const key = getKey();
    if (!key) return cb('Sem chave Gemini. Conecte a sincronização (Ajustes → Sincronizar) ou cadastre a chave.');
    const fila = modelo && modelo !== MODEL_MAIN ? [modelo, ...MODELS.filter(m => m !== modelo && m !== MODEL_MAIN)] : MODELS;
    const model = fila[i];
    const next = () => geminiDirect(system, parts, cb, modelo, i + 1, false);
    const gc = { temperature: 0.2 };
    if (!semThink) gc.thinkingConfig = { thinkingLevel: 'low' };
    GM_xmlhttpRequest({
      method: 'POST',
      url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      timeout: 120000,
      data: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts }], generationConfig: gc }),
      onload: r => {
        if (r.status >= 200 && r.status < 300) {
          try {
            const j = JSON.parse(r.responseText);
            const out = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
            if (out) return cb(null, out, model);
            return i + 1 < fila.length ? next() : cb('Resposta vazia do modelo.');
          } catch (e) { return cb('Falha ao ler resposta: ' + e.message); }
        }
        let msg = '';
        try { msg = JSON.parse(r.responseText).error.message; } catch (_) { msg = (r.responseText || '').slice(0, 200); }
        if (r.status === 400 && !semThink && /thinking/i.test(msg)) return geminiDirect(system, parts, cb, modelo, i, true); // modelo sem nível de raciocínio
        if (i + 1 < fila.length && [400, 404, 429, 500, 503].includes(r.status) && !/API key/i.test(msg)) return next();
        cb(`Erro ${r.status} (${model}): ${msg}`);
      },
      onerror: () => (i + 1 < fila.length ? next() : cb('Falha de rede.')),
      ontimeout: () => (i + 1 < fila.length ? next() : cb('Tempo esgotado.')),
    });
  }

  function rewrite(c, inst, usarCtx, cb, isFam) {
    let prompt = isFam ? '' : kbBlock();
    if (usarCtx && c.contexto) prompt += `CONTEXTO (últimas mensagens da conversa, da mais antiga para a mais recente):\n${c.contexto}\n\n`;
    prompt += `INSTRUÇÃO: ${inst}\n\nRASCUNHO A REESCREVER:\n<<<\n${c.text}\n>>>`;
    gemini(isFam ? famSystem() : BASE, [{ text: prompt }], (err, out, model) => {
      if (err) return cb(err);
      out = out.replace(/^<<<\s*|\s*>>>$/g, '').replace(/^["“](.*)["”]$/s, '$1').trim();
      cb(null, out, model);
    });
  }

  function blobToBase64(blob) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result).split(',')[1]);
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  // =====================================================================
  // 7B. TRANSCRIÇÕES SALVAS (v1.13) — neste computador (Tampermonkey) + nuvem (tabela wa_transcricoes), 90 dias
  // =====================================================================
  // Chave = id da mensagem do WhatsApp (data-id), igual em qualquer computador. Cada áudio é pago uma vez só:
  // ao abrir a conversa, o texto salvo aparece embaixo do balão sem dar play. “Refazer” é o único que gasta de novo.
  const TR_KEY = 'tr_store', TR_DIAS = 90, TR_MAX = 4000;
  let trStore = null, trOcupado = false, trTimer = null;
  const trLigado = () => GM_getValue('tr_guardar', true) !== false;
  const trIdOk = id => typeof id === 'string' && /^(true|false)_[^_]+@[^_]+_.+/.test(id); // só mensagem real (não o id provisório “audio_…”)
  function trAll() {
    if (!trStore) {
      trStore = GM_getValue(TR_KEY, {}) || {};
      const lim = Date.now() - TR_DIAS * 864e5; let mud = false;
      for (const k of Object.keys(trStore)) if (!(trStore[k] && trStore[k].t && trStore[k].at > lim)) { delete trStore[k]; mud = true; }
      if (mud) GM_setValue(TR_KEY, trStore);
    }
    return trStore;
  }
  function trGravarLocal() {
    const ks = Object.keys(trStore);
    if (ks.length > TR_MAX) ks.sort((a, b) => trStore[a].at - trStore[b].at).slice(0, ks.length - TR_MAX).forEach(k => delete trStore[k]);
    GM_setValue(TR_KEY, trStore);
  }
  function trSalvar(id, a) {
    if (!trLigado() || !trIdOk(id) || !a || !a.transcript) return;
    const bm = Object.assign({}, a.byModel || {}); if (a.model) delete bm[a.model];
    trAll()[id] = { t: a.transcript, m: a.model || '', s: a.summary || '', bm, at: Date.now(), up: 0 };
    trGravarLocal();
    clearTimeout(trTimer); trTimer = setTimeout(trSincronizar, 1500);
  }
  // mostra as transcrições salvas nos balões visíveis, sem precisar dar play
  function trAplicar() {
    if (!trLigado()) return;
    const s = trAll();
    document.querySelectorAll('#main [data-id]').forEach(r => {
      const id = r.getAttribute('data-id'), reg = id && s[id];
      if (!reg) return;
      const a = audios.get(id);
      if (a && (a.transcript || a.busy)) return;
      const n = a || { blob: null, at: reg.at };
      n.transcript = reg.t; n.model = reg.m || null; n.summary = reg.s || null; n.byModel = Object.assign({}, reg.bm || {}); n.salva = true;
      audios.set(id, n);
    });
  }
  // nuvem: sobe o que está pendente e baixa o que mudou desde a última vez. Falha não atrapalha: tenta de novo no próximo ciclo.
  async function trSincronizar() {
    const sb = getSb();
    if (!trLigado() || !sb || !sb.refresh || trOcupado) return;
    trOcupado = true;
    try {
      const tok = await sbToken(), s = trAll(), uid = getSb().uid;
      const pend = Object.keys(s).filter(k => !s[k].up).slice(0, 50);
      if (pend.length && uid) {
        const corpo = pend.map(k => ({ user_id: uid, msg_id: k, texto: s[k].t, modelo: s[k].m || null, resumo: s[k].s || null, outros: s[k].bm || {}, updated_at: 'now' })); // 'now' = relógio do servidor
        const marcas = pend.map(k => s[k].at);
        const w = await sbReq('POST', '/rest/v1/wa_transcricoes?on_conflict=user_id,msg_id', corpo, tok);
        if (w.status >= 200 && w.status < 300) { pend.forEach((k, i) => { if (s[k] && s[k].at === marcas[i]) s[k].up = 1; }); trGravarLocal(); }
      }
      const lim = new Date(Date.now() - TR_DIAS * 864e5).toISOString();
      const desde = GM_getValue('tr_pull', '') || lim;
      const r = await sbReq('GET', '/rest/v1/wa_transcricoes?select=msg_id,texto,modelo,resumo,outros,updated_at&updated_at=gt.' + encodeURIComponent(desde) + '&order=updated_at.asc&limit=1000', null, tok);
      if (r.status === 200 && Array.isArray(r.json) && r.json.length) {
        let mud = false;
        r.json.forEach(x => {
          const cur = s[x.msg_id];
          if (cur && !cur.up) return; // o deste computador ainda não subiu: ele vale
          if (cur && cur.t === x.texto && (cur.s || '') === (x.resumo || '')) return;
          s[x.msg_id] = { t: x.texto, m: x.modelo || '', s: x.resumo || '', bm: x.outros || {}, at: Date.parse(x.updated_at) || Date.now(), up: 1 };
          const a = audios.get(x.msg_id); if (a && !a.busy) { a.transcript = null; a.v = (a.v || 0) + 1; } // reaplica o texto novo
          mud = true;
        });
        if (mud) trGravarLocal();
        GM_setValue('tr_pull', r.json[r.json.length - 1].updated_at);
      }
    } catch (_) { /* próxima rodada */ } finally { trOcupado = false; }
  }
  setTimeout(trSincronizar, 9000);
  setInterval(trSincronizar, 5 * 60e3);

  // =====================================================================
  // 8. TRANSCRIÇÃO — botão e texto dentro do próprio balão do áudio
  // =====================================================================
  function rowOf(id) {
    try { return document.querySelector(`#main [data-id="${CSS.escape(id)}"]`); } catch (_) { return null; }
  }

  function decorate(id) {
    const a = audios.get(id);
    const row = a && rowOf(id);
    if (!row) return;
    const out = id.startsWith('true_');
    let box = row.querySelector(':scope > .gz-tr, :scope > .gz-tr-btn');
    const want = a.transcript ? 'tr' : 'btn';
    if (box && box.dataset.kind === want && box.dataset.v === String(a.v || 0)) return;
    if (box) box.remove();

    if (!a.transcript) {
      box = el('button', { cls: 'gz-tr-btn' + (out ? ' out' : ''), text: a.busy ? '⏳ Transcrevendo…' : '📝 Transcrever este áudio' });
      box.dataset.kind = 'btn'; box.dataset.v = String(a.v || 0);
      box.addEventListener('mousedown', e => e.preventDefault());
      box.addEventListener('click', e => { e.stopPropagation(); transcribe(id); });
    } else {
      box = el('div', { cls: 'gz-tr' + (out ? ' out' : '') },
        el('div', { cls: 'gz-tr-h' },
          el('span', { text: '📝 Transcrição' + (a.model ? ' · ' + modelName(a.model) : '') }),
          el('button', { text: 'Copiar', onclick: e => { e.stopPropagation(); copy(a.transcript); } }),
          el('button', { text: 'Responder', onclick: e => { e.stopPropagation(); ctx = capture(); openReply(a.transcript); } }),
          el('button', { text: a.summary ? (a.showSum ? 'Ocultar resumo' : 'Ver resumo') : (a.busy ? 'Resumindo…' : 'Resumir'), onclick: e => { e.stopPropagation(); toggleSummary(id); } })),
        el('div', { text: a.transcript }),
        a.blob ? el('div', { cls: 'gz-tr-h', style: 'margin:4px 0 0' }, el('button', {
          text: '↻ Refazer com ' + modelName(/transcribe/.test(a.model || '') ? MODEL_AUDIO : MODEL_TR) + ' (comparar)',
          onclick: e => { e.stopPropagation(); retranscribe(id); } })) : el('div', { cls: 'gz-tr-h', style: 'margin:4px 0 0;opacity:.7', text: '💾 Transcrição salva — para refazer, dê play no áudio.' }),
        a.summary && a.showSum ? el('div', { cls: 'gz-tr-sum', text: a.summary }) : null);
      box.dataset.kind = 'tr'; box.dataset.v = String(a.v || 0);
    }
    row.append(box);
  }

  function decorateAll() { for (const id of audios.keys()) decorate(id); }
  function bump(id) { const a = audios.get(id); if (a) { a.v = (a.v || 0) + 1; decorate(id); } }

  // refaz a transcrição com o outro modelo (guarda as duas: alternar é instantâneo)
  function retranscribe(id) {
    const a = audios.get(id);
    if (!a || a.busy) return;
    a.byModel = a.byModel || {};
    if (a.model) a.byModel[a.model] = a.transcript;
    const alvo = /transcribe/.test(a.model || '') ? MODEL_AUDIO : MODEL_TR; // v1.14: alterna Transcribe 1 ↔ Hydrogen
    const pronto = Object.keys(a.byModel).find(m => m !== a.model && (alvo === MODEL_TR ? /transcribe/.test(m) : !/transcribe/.test(m)));
    a.summary = null;
    if (pronto) { a.transcript = a.byModel[pronto]; a.model = pronto; trSalvar(id, a); return bump(id); }
    a.transcript = null;
    transcribe(id, alvo);
  }

  async function transcribe(id = lastAudioId, modelo) {
    const a = id && audios.get(id);
    if (!a) return toast('Dê play no áudio que você quer transcrever (pode pausar logo) e clique em "📝 Transcrever este áudio" embaixo dele.', 6000);
    if (a.busy) return;
    if (a.transcript) {
      const row = rowOf(id);
      if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' }); else showTranscriptPanel(a);
      return;
    }
    a.busy = true; bump(id);
    let b64;
    try { b64 = await blobToBase64(a.blob); } catch (e) { a.busy = false; bump(id); return toast('Não consegui ler o áudio: ' + e.message, 5000); }
    const mime = (a.blob.type || 'audio/ogg').split(';')[0];
    const pedido = modelo || MODEL_TR; // v1.14: padrão = Gemini Transcribe 1
    const fim = (err, out, model) => {
      a.busy = false;
      if (err) {
        if (a.byModel && a.model && a.byModel[a.model]) a.transcript = a.byModel[a.model]; // volta à anterior
        bump(id); return toast(err, 7000);
      }
      a.transcript = out; a.model = model; a.salva = false;
      trSalvar(id, a);
      if (model !== pedido) toast(`${modelName(pedido)} indisponível agora; veio ${modelName(model)}.`, 5000);
      bump(id);
      if (!rowOf(id)) showTranscriptPanel(a); // áudio sem balão identificado
    };
    const comHydrogen = m => gemini(TRANSCRICAO, [{ text: 'Transcreva o áudio.' }, { inline_data: { mime_type: mime, data: b64 } }], fim, { modelo: m });
    if (pedido !== MODEL_TR) return comHydrogen(pedido);
    geminiTranscribe(b64, mime).then(
      r => fim(null, r.texto, r.modelo),
      e => { console.warn('[Suíte] Transcribe 1 falhou; usando o Hydrogen:', e && e.message || e); comHydrogen(MODEL_AUDIO); }); // reserva automática
  }

  // v1.14 — Gemini Transcribe 1: pela nuvem (função "transcrever" do Supabase, chave só lá) ou direto com a chave deste navegador.
  const TR_CFG = () => ({ language_codes: ['pt-BR'], mode: 'smart', custom_vocabulary: trVocab() });
  function trTextoDe(d) {
    if (d && typeof d.output_text === 'string' && d.output_text.trim()) return d.output_text.trim();
    const ped = [];
    for (const st of (d && (Array.isArray(d.steps) ? d.steps : Array.isArray(d.outputs) ? d.outputs : [])) || []) {
      for (const p of (Array.isArray(st && st.content) ? st.content : [st])) if (p && typeof p.text === 'string' && (p.type === undefined || p.type === 'text')) ped.push(p.text);
    }
    return ped.join('').trim();
  }
  async function geminiTranscribe(b64, mime) {
    const post = (url, headers, body) => new Promise(res => GM_xmlhttpRequest({
      method: 'POST', url, timeout: 120000, headers: Object.assign({ 'Content-Type': 'application/json' }, headers), data: JSON.stringify(body),
      onload: x => { let j = null; try { j = JSON.parse(x.responseText); } catch (_) {} res({ status: x.status, json: j }); },
      onerror: () => res({ status: 0, json: null }), ontimeout: () => res({ status: -1, json: null }),
    }));
    if (usaNuvem()) {
      const tok = await sbToken(), sb = getSb();
      const r = await post(sb.url.replace(/\/+$/, '') + '/functions/v1/transcrever', { apikey: sb.key, Authorization: 'Bearer ' + tok }, { audio: b64, mime, modo: 'smart', vocabulario: trVocab() });
      const d = r.json || {};
      if (r.status < 200 || r.status >= 300 || !d.texto) throw new Error(`${r.status} ${String(d.detalhe || d.erro || 'sem resposta').slice(0, 200)}`);
      return { texto: String(d.texto).trim(), modelo: d.modelo || MODEL_TR };
    }
    const key = GM_getValue('gemini_key', '');
    if (!key) throw new Error('sem chave');
    const r = await post('https://generativelanguage.googleapis.com/v1beta/interactions', { 'x-goog-api-key': key },
      { model: MODEL_TR, input: [{ type: 'audio', data: b64, mime_type: mime }], generation_config: { transcription_config: TR_CFG() }, store: false });
    const texto = r.status >= 200 && r.status < 300 ? trTextoDe(r.json) : '';
    if (!texto) throw new Error(`${r.status} ${String(r.json && r.json.error && r.json.error.message || 'sem texto').slice(0, 200)}`);
    return { texto, modelo: MODEL_TR };
  }

  function toggleSummary(id) {
    const a = audios.get(id);
    if (!a || a.busy) return;
    if (a.summary) { a.showSum = !a.showSum; bump(id); return; }
    a.busy = true; bump(id);
    rewrite({ text: a.transcript, contexto: '' },
      'Resuma em até 5 tópicos curtos (iniciados por "• "): o que a pessoa pede ou informa, dados clínicos relevantes, prazos e o que precisa ser respondido. Sem introdução.',
      false, (err, out) => {
        a.busy = false;
        if (err) { bump(id); return toast(err, 7000); }
        a.summary = out; a.showSum = true; trSalvar(id, a); bump(id);
      });
  }

  function showTranscriptPanel(a) {
    stage = 'result';
    const ta = el('textarea'); ta.value = a.transcript || '';
    shell('· transcrição do último áudio', ta,
      el('div', { cls: 'gz-row' },
        el('button', { cls: 'gz-b pri', text: 'Copiar', onclick: () => copy(ta.value) })));
  }

  function showAudioChip() {
    if (!document.body) return;
    let c = document.getElementById('gz-chip');
    if (!c) {
      c = el('div', { id: 'gz-chip', title: 'Transcreve o último áudio tocado (Alt+T)' });
      c.addEventListener('mousedown', e => e.preventDefault());
      c.addEventListener('click', () => { c.remove(); transcribe(); });
      document.body.append(c);
    }
    c.textContent = '🎙️ Transcrever o áudio que está tocando (Alt+T)';
    clearTimeout(showAudioChip._t);
    showAudioChip._t = setTimeout(() => c.remove(), 15000);
  }

  // =====================================================================
  // 9. PAINEL DE REESCRITA
  // =====================================================================
  let panel = null, stage = 'closed';

  function close() { if (panel) panel.remove(); panel = null; stage = 'closed'; }

  function shell(sub, ...body) {
    if (panel) panel.remove();
    panel = el('div', { id: 'gz-panel' },
      el('div', { cls: 'gz-h' },
        el('span', {}, '✨ Reescrever ', el('span', { cls: 'gz-sub', text: sub })),
        el('button', { cls: 'gz-x', text: '×', title: 'Fechar (Esc)', onclick: close })),
      ...body);
    panel.addEventListener('keydown', e => e.stopPropagation());
    document.body.append(panel); placePanel();
  }

  const usarCtx = () => GM_getValue('use_ctx', true);

  function outsideSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return '';
    const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    if (!node || !node.closest('#main') || node.closest('footer') || node.closest('#gz-panel')) return '';
    return sel.toString().trim();
  }

  function openMenu() {
    const quote = outsideSelection();
    ctx = capture();
    if (!ctx) return toast('Abra uma conversa primeiro.');
    if (quote) return openReply(quote);
    if (!ctx.text) return openReply('');
    stage = 'menu';
    const nCtx = ctx.contexto ? ctx.contexto.split('\n').length : 0;
    const cb = el('input', { type: 'checkbox' });
    cb.checked = usarCtx();
    cb.addEventListener('change', () => GM_setValue('use_ctx', cb.checked));
    shell(ctx.scope === 'sel' ? '· trecho selecionado' : '· mensagem inteira',
      el('div', { cls: 'gz-modes' },
        MODOS.map(m => el('button', { cls: 'gz-m', style: m.fam && toneOf(currentChatName()) === 'fam' ? 'border-color:#00a884' : '', onmousedown: e => e.preventDefault(), onclick: () => choose(m) },
          el('b', { text: m.k }), m.nome, el('small', { text: m.desc })))),
      el('label', { cls: 'gz-ctx' }, cb, `Usar contexto da conversa (${nCtx} últimas mensagens) — tecla C`),
      el('div', { cls: 'gz-row' }, el('button', { cls: 'gz-b', text: '💬 Sugerir resposta nova (tecla S)', onmousedown: e => e.preventDefault(), onclick: () => openReply('') })),
      el('div', { cls: 'gz-msg', text: 'Teclas 1–7 · Esc fecha · nada é enviado sem você apertar Enter no WhatsApp' }));
  }

  // ---------- RESPONDER: sugere resposta a partir da conversa (com áudios transcritos) ----------
  let rctx = null; // {comp ctx, quote, draft}

  function openReply(quote) {
    if (!ctx) ctx = capture();
    if (!ctx) return toast('Abra uma conversa primeiro.');
    const prevNote = rctx && rctx.quote === (quote || '') ? rctx.note : '';
    rctx = { c: ctx, quote: quote || '', draft: ctx.text || '', note: prevNote || '' };
    stage = 'rmenu';
    try { loadKb(); } catch (_) {}
    const nota = el('textarea', { placeholder: 'Contexto para a IA (opcional): o que você quer dizer, fatos que só você sabe, decisão tomada… Ex.: "já falei com a direção; equipamento só para urgência; priorizar extremidades".' });
    nota.value = rctx.note; nota.style.minHeight = '58px'; nota.style.marginBottom = '6px';
    nota.addEventListener('input', () => { rctx.note = nota.value; });
    const n = (getContext(N_CONVERSA) || '').split('\n').filter(Boolean).length;
    const nAud = [...audios.values()].filter(a => a.transcript).length;
    const sub = quote ? '· responder ao trecho selecionado' : '· sugerir resposta à conversa';
    shell(sub,
      quote ? el('div', { cls: 'gz-orig', text: quote }) : null,
      nota,
      el('div', { cls: 'gz-modes' },
        TONS.map(t => el('button', { cls: 'gz-m', style: t.fam && toneOf(currentChatName()) === 'fam' ? 'border-color:#00a884' : '', onmousedown: e => e.preventDefault(), onclick: () => chooseTone(t) },
          el('b', { text: t.k }), t.nome, el('small', { text: t.desc })))),
      el('div', { cls: 'gz-msg', text: `Lê as últimas ${n} mensagens${nAud ? ` + áudios transcritos` : ''}${rctx.draft ? ' e usa seu rascunho como base' : ''}. Áudio só entra se tiver sido transcrito (📝).` }),
      el('div', { cls: 'gz-msg', text: 'Escreva o contexto (opcional) e escolha o tom · teclas 1–6 fora do campo · Esc fecha · nada é enviado sozinho' }));
    panel.querySelector('.gz-h span').firstChild.textContent = '💬 Responder ';
  }

  function chooseTone(t) {
    const chat = currentChatName();
    if (t.inst) { fam = !!t.fam; setTone(chat, fam ? 'fam' : 'pro'); return runReply(t.inst, t.nome, (rctx.note || '').trim()); }
    fam = toneOf(chat) === 'fam'; // "Eu digo o quê": segue o último tom usado nesta conversa
    stage = 'rfree';
    const ta = el('textarea', { placeholder: 'Ex.: confirmar que vou reforçar com a direção que o portátil é só para urgência; agradecer o retorno' });
    ta.value = rctx.note || '';
    ta.style.minHeight = '70px';
    const go = () => { const v = ta.value.trim(); if (!v) return; runReply(fam ? TONS[5].inst : 'Tom técnico e cordial.', fam ? 'Sua ideia · familiar' : 'Sua ideia', v); };
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
    shell('· o que você quer responder', ta,
      el('div', { cls: 'gz-row' },
        el('button', { cls: 'gz-b', text: 'Voltar', onclick: () => openReply(rctx.quote) }),
        el('button', { cls: 'gz-b pri', text: 'Gerar (Ctrl+Enter)', onclick: go })));
    panel.querySelector('.gz-h span').firstChild.textContent = '💬 Responder ';
    ta.focus();
  }

  function runReply(tom, nome, ideia) {
    const r = rctx;
    stage = 'loading';
    shell(`· ${nome}`, el('div', { cls: 'gz-msg', text: 'Lendo a conversa e preparando a resposta…' }));
    panel.querySelector('.gz-h span').firstChild.textContent = '💬 Responder ';
    const isFam = fam;
    let prompt = (isFam ? `CONVERSA COM: ${currentChatName() || '(familiar)'}\n\n` : kbBlock()) + `CONVERSA (da mais antiga para a mais recente; "Eu (Dr. Gaspar)" sou eu):\n${getContext(N_CONVERSA) || '(sem mensagens visíveis)'}\n\n`;
    if (r.quote) prompt += `RESPONDA PRINCIPALMENTE A ESTE TRECHO:\n<<<\n${r.quote}\n>>>\n\n`;
    else prompt += 'TAREFA: escreva minha próxima mensagem, respondendo ao que o interlocutor disse/perguntou mais recentemente e ainda não foi respondido por mim.\n\n';
    if (r.draft) prompt += `MEU RASCUNHO (use como base do conteúdo):\n<<<\n${r.draft}\n>>>\n\n`;
    if (ideia) prompt += `O QUE EU QUERO DIZER: ${ideia}\n\n`;
    prompt += `TOM: ${tom}`;
    if (isFam) prompt = prompt.replace(/Eu \(Dr\. Gaspar\)/g, 'Eu (Gabriel)');
    gemini(isFam ? famSystem() : RESP_BASE, [{ text: prompt }], (err, out, model) => {
      if (stage === 'closed') return;
      if (err) {
        stage = 'error';
        return shell(`· ${nome}`, el('div', { cls: 'gz-msg gz-err', text: err }),
          el('div', { cls: 'gz-row' },
            el('button', { cls: 'gz-b', text: 'Voltar', onclick: () => openReply(r.quote) }),
            el('button', { cls: 'gz-b pri', text: 'Tentar de novo', onclick: () => runReply(tom, nome, ideia) })));
      }
      out = out.replace(/^<<<\s*|\s*>>>$/g, '').replace(/^["“](.*)["”]$/s, '$1').trim();
      stage = 'result';
      const ta = el('textarea'); ta.value = out;
      const apply = async () => { const txt = ta.value; close(); await replaceText(r.c, txt); };
      ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); apply(); } });
      shell(`· ${nome} · ${modelName(model)}`,
        r.quote ? el('div', { cls: 'gz-orig', text: r.quote }) : null,
        ta,
        el('div', { cls: 'gz-msg', text: 'Revise os [colchetes] antes de enviar.' }),
        orientRow(v => { r.note = [ideia, v].filter(Boolean).join(' | '); runReply(tom, nome, r.note); }),
        el('div', { cls: 'gz-row' },
          el('button', { cls: 'gz-b', text: 'Voltar', onclick: () => openReply(r.quote) }),
          el('button', { cls: 'gz-b', text: 'Refazer', onclick: () => runReply(tom, nome, ideia) }),
          el('button', { cls: 'gz-b', text: 'Copiar', onclick: () => copy(ta.value) }),
          el('button', { cls: 'gz-b pri', text: (r.draft ? 'Substituir' : 'Inserir') + ' (Ctrl+Enter)', onclick: apply })));
      panel.querySelector('.gz-h span').firstChild.textContent = '💬 Responder ';
      ta.focus();
    });
  }

  function choose(m) {
    const chat = currentChatName();
    if (m.inst) { fam = !!m.fam; setTone(chat, fam ? 'fam' : 'pro'); return run(m.inst, m.nome); }
    fam = false;
    stage = 'free';
    const ta = el('textarea', { placeholder: 'Ex.: responda à última mensagem agradecendo e dizendo que o laudo sai hoje à tarde, tom técnico' });
    ta.value = GM_getValue('last_free', '');
    ta.style.minHeight = '70px';
    const go = () => { const v = ta.value.trim(); if (!v) return; GM_setValue('last_free', v); run(v, 'Livre'); };
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
    shell('· instrução livre', ta,
      el('div', { cls: 'gz-row' },
        el('button', { cls: 'gz-b', text: 'Voltar', onclick: backToMenu }),
        el('button', { cls: 'gz-b pri', text: 'Reescrever (Ctrl+Enter)', onclick: go })));
    ta.focus();
  }

  function backToMenu() { const keep = ctx; openMenu(); if (!ctx || !ctx.text) { ctx = keep; } }

  function run(inst, nome) {
    stage = 'loading';
    const comCtx = usarCtx() && !!ctx.contexto;
    shell(`· ${nome}`, el('div', { cls: 'gz-msg', text: comCtx ? 'Lendo a conversa e reescrevendo…' : 'Reescrevendo…' }));
    const myCtx = ctx, isFam = fam;
    rewrite(myCtx, inst, comCtx, (err, out, model) => {
      if (stage === 'closed') return;
      if (err) {
        stage = 'error';
        return shell(`· ${nome}`, el('div', { cls: 'gz-msg gz-err', text: err }),
          el('div', { cls: 'gz-row' },
            el('button', { cls: 'gz-b', text: 'Voltar', onclick: backToMenu }),
            el('button', { cls: 'gz-b pri', text: 'Tentar de novo', onclick: () => run(inst, nome) })));
      }
      stage = 'result';
      const ta = el('textarea');
      ta.value = out;
      const apply = async () => { const txt = ta.value; close(); await replaceText(myCtx, txt); };
      ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); apply(); } });
      shell(`· ${nome}${comCtx ? ' · com contexto' : ''} · ${modelName(model)}`,
        el('div', { cls: 'gz-orig', text: myCtx.text }),
        ta,
        orientRow(v => run(inst + ' Orientação adicional do Dr. Gaspar: ' + v, nome)),
        el('div', { cls: 'gz-row' },
          el('button', { cls: 'gz-b', text: 'Voltar', onclick: backToMenu }),
          el('button', { cls: 'gz-b', text: 'Refazer', onclick: () => run(inst, nome) }),
          el('button', { cls: 'gz-b', text: 'Copiar', onclick: () => copy(ta.value) }),
          el('button', { cls: 'gz-b pri', text: 'Substituir (Ctrl+Enter)', onclick: apply })));
      ta.focus();
    }, isFam);
  }

  // =====================================================================
  // 10. ATALHOS E BOTÃO
  // =====================================================================
  document.addEventListener('keydown', e => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyR') {
      e.preventDefault(); e.stopPropagation();
      return stage === 'closed' ? openMenu() : close();
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyT') {
      e.preventDefault(); e.stopPropagation();
      return transcribe();
    }
    if (stage === 'closed') return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return close(); }
    if (e.target && e.target.closest && e.target.closest('#gz-panel') && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (stage === 'rmenu' && /^[1-6]$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); return chooseTone(TONS[+e.key - 1]); }
    if (stage === 'menu' && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); return openReply(''); }
    if (stage === 'menu') {
      if (/^[1-7]$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); return choose(MODOS[+e.key - 1]); }
      if (e.key.toLowerCase() === 'c') {
        e.preventDefault(); e.stopPropagation();
        const cb = panel && panel.querySelector('.gz-ctx input');
        if (cb) { cb.checked = !cb.checked; GM_setValue('use_ctx', cb.checked); }
      }
    }
  }, true);

  function ensureFab() {
    if (document.getElementById('gz-fab') || !document.body) return;
    const b = el('button', { id: 'gz-fab', text: '✨', title: 'Reescrever mensagem (Alt+R · Mac: Option+R)' });
    b.addEventListener('mousedown', e => e.preventDefault()); // mantém a seleção do texto
    b.addEventListener('click', () => { if (b.dataset.moved) return; stage === 'closed' ? openMenu() : close(); });
    b.title += ' · arraste para mover';
    document.body.append(b);
    const p = GM_getValue('fab_pos', null);
    if (p) Object.assign(b.style, { left: Math.max(0, Math.min(innerWidth - 40, p.x)) + 'px', top: Math.max(0, Math.min(innerHeight - 40, p.y)) + 'px', right: 'auto', bottom: 'auto' });
    makeDraggable(b, 'fab_pos');
  }

  setInterval(() => {
    ensureFab();
    const fab = document.getElementById('gz-fab');
    if (fab) fab.style.display = document.querySelector('#main footer') && !GM_getValue('hide_fab', false) ? '' : 'none';
    try { trAplicar(); } catch (_) {}
    decorateAll(); // a lista de mensagens é redesenhada ao rolar; recoloca botões/transcrições
  }, 1200);

  // =====================================================================
  // 11. LAYOUT, LIMPEZA, FIXADOS EXTRAS E PRIVACIDADE  (v1.4)
  //   Alt+S ajustes · Alt+B ocultar/mostrar barra · Alt+P privacidade
  // =====================================================================
  const UI_DEF = {
    layoutOn: true, sideW: 340, sideZoom: 100, sideHidden: false,
    headZoom: 100, headMain: false, hideTitle: false, railZoom: 100,
    railHide: ['chamadas', 'ligações', 'calls', 'status', 'canais', 'channels', 'comunidades', 'communities', 'anunciar', 'advertise'],
    hiddenSel: [], fixTop: true, pins: [], hideBt: true,
  };
  let ui = Object.assign({}, UI_DEF, GM_getValue('ui_cfg', {}));
  const saveUi = () => GM_setValue('ui_cfg', ui);
  const comp = {}; // compensação de zoom por alvo
  const IS_TOP = window.top === window;

  // ---------- privacidade (v1.16): dois grupos independentes ----------
  //  • TELA   (desfoque)                      → GM 'priv_tela'   · só neste computador, fora da sincronização
  //  • SINAIS (o que os outros recebem)       → GM 'priv_sinais' · sincroniza entre os computadores (seção 17)
  const PT_DEF = { on: false, nomes: true, fotos: true, previas: true, mensagens: true, campo: false, audios: false, status: false };
  const PS_DEF = { online: true, digitando: true, gravando: true, leitura: false, status: false };
  // até a 1.15 o desfoque era ui.privacy e ia junto na sincronização; a 1ª abertura da 1.16 herda o estado deste computador
  if (GM_getValue('priv_tela', null) === null) GM_setValue('priv_tela', Object.assign({}, PT_DEF, { on: !!ui.privacy }));
  const lerTela = () => Object.assign({}, PT_DEF, GM_getValue('priv_tela', null) || {});
  const lerSinais = () => Object.assign({}, PS_DEF, GM_getValue('priv_sinais', null) || {});
  let pTela = lerTela(), pSinais = lerSinais();
  function setTela(o) { pTela = Object.assign({}, pTela, o); GM_setValue('priv_tela', pTela); renderUiCss(); try { placeRailbar(); } catch (_) {} }
  function toggleTela() {
    const partes = ['nomes', 'fotos', 'previas', 'mensagens', 'campo', 'audios', 'status'];
    if (!pTela.on && !partes.some(k => pTela[k])) return toast('Escolha em Ajustes (Alt+S) o que deve ser desfocado.', 3500);
    setTela({ on: !pTela.on });
    toast(pTela.on ? '🔒 Desfoque ligado neste computador.' : 'Desfoque desligado.', 1500);
  }
  function cssPriv(p) {
    if (!p.on) return '';
    const B = '{filter:blur(6px) !important;transition:filter .1s}\n';
    const LIN = ['#pane-side [role="listitem"]:not(:hover)', '#pane-side [role="row"]:not(:hover)', '#gz-pinsec .gz-prow:not(:hover)'];
    const nas = (...x) => LIN.flatMap(l => x.map(y => l + ' ' + y));
    const sel = [];
    if (p.nomes && p.fotos && p.previas) sel.push(...LIN);                 // tudo marcado = linha inteira (não depende dos nomes internos)
    else {
      if (p.nomes) sel.push(...nas('[data-testid="cell-frame-title"]', '.gz-nm'));
      if (p.fotos) sel.push(...nas('img', '[data-icon^="default"]', '.gz-av'));
      if (p.previas) sel.push(...nas('[data-testid="cell-frame-secondary"]', '[data-testid="last-msg-status"]'));
    }
    if (p.nomes) sel.push('#main header:not(:hover) span');
    if (p.fotos) sel.push('#main header:not(:hover) img', '#main header:not(:hover) [data-icon^="default"]');
    if (p.mensagens) sel.push('#main [data-id]:not(:hover)');
    else {
      if (p.nomes) sel.push('#main [data-id]:not(:hover) [data-testid="author"]');
      if (p.fotos) sel.push('#main [data-id]:not(:hover) [data-testid="group-chat-profile-picture"]');
    }
    if (p.campo) sel.push('#main footer [contenteditable="true"]:not(:hover):not(:focus)');
    if (p.status) sel.push('.statusList [role="listitem"]:not(:hover)', '[data-animate-status-viewer]:not(:hover)');
    let css = sel.length ? sel.join(',') + B : '';
    // regra à parte: se o navegador não aceitar :has, só esta cai
    if (p.audios && !p.mensagens) css += `#main [data-id]:not(:hover):has(${SEL_AUDIO})` + B;
    return css;
  }
  const SEL_AUDIO = 'audio,[data-icon*="ptt"],[data-icon*="audio"],[aria-label*="mensagem de voz" i],[aria-label*="voice message" i]';

  GM_addStyle(`
    #gz-pinsec{flex:0 0 auto;max-height:45%;overflow:auto;border-bottom:1px solid rgba(134,150,160,.25)}
    #gz-pinsec .gz-pinhead{display:flex;align-items:center;gap:4px;padding:3px 12px;font:11.5px -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#8696a0}
    #gz-pinsec .gz-sp{flex:1}
    #gz-pinsec .gz-act{background:none;border:none;color:#8696a0;cursor:pointer;font-size:13px;padding:1px 4px}
    #gz-pinsec .gz-act:hover{color:#00a884}
    #gz-pinsec .gz-prow{position:relative;cursor:pointer;overflow:hidden}
    #gz-pinsec .gz-prow:hover{background:rgba(134,150,160,.12)}
    #gz-pinsec .gz-prow.active{background:rgba(134,150,160,.22)}
    #gz-pinsec .gz-prow.ph{display:flex;align-items:center;gap:12px;height:64px;padding:0 14px;font:15px -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:inherit}
    #gz-pinsec .gz-av{width:44px;height:44px;border-radius:50%;background:#2a3942;color:#e9edef;display:flex;align-items:center;justify-content:center;font-weight:600;flex:0 0 auto}
    #gz-pinsec .gz-nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #gz-rowpin{position:fixed;z-index:99997;width:24px;height:24px;border-radius:50%;border:1px solid rgba(134,150,160,.5);background:#202c33;
      color:#e9edef;font-size:12px;line-height:22px;text-align:center;padding:0;cursor:pointer;opacity:.85;display:none;filter:grayscale(1)}
    #gz-rowpin:hover{opacity:1;filter:none;border-color:#00a884}
    #gz-rowpin.on{filter:none;border-color:#00a884}
    #gz-gear{position:fixed;right:28px;bottom:124px;z-index:99999;width:26px;height:26px;border-radius:50%;border:none;background:#2a3942;
      color:#8696a0;font-size:14px;cursor:pointer;opacity:.75;box-shadow:0 1px 4px rgba(0,0,0,.35)}
    #gz-gear:hover{opacity:1;color:#00a884}
    #gz-handle{position:fixed;z-index:99998;width:7px;cursor:ew-resize;background:transparent}
    #gz-handle:hover,#gz-handle.drag{background:rgba(0,168,132,.55)}
    #gz-showside{position:fixed;left:0;top:45%;z-index:99999;background:#00a884;color:#111b21;border:none;border-radius:0 8px 8px 0;
      padding:10px 5px;cursor:pointer;font-weight:700;opacity:.75}
    #gz-showside:hover{opacity:1}
    #gz-pick{position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #f15c6d;background:rgba(241,92,109,.15);box-sizing:border-box}
    #gz-pick::after{content:attr(data-info);position:absolute;left:0;top:-22px;background:#f15c6d;color:#fff;font:12px Arial;padding:2px 6px;border-radius:4px;white-space:nowrap}
    #gz-panel.gz-wide{max-height:82vh;overflow:auto}
    #gz-panel .gz-sec{margin:12px 0 5px;font-weight:600;color:#00a884;font-size:11.5px;text-transform:uppercase;letter-spacing:.05em}
    #gz-panel .gz-line{display:flex;align-items:center;gap:8px;margin:4px 0;font-size:13px}
    #gz-panel .gz-line input[type=range]{flex:1;accent-color:#00a884}
    #gz-panel .gz-k{width:92px;color:#8696a0}
    #gz-panel .gz-v{width:52px;text-align:right}
    #gz-panel .gz-chk{display:flex;align-items:center;gap:7px;font-size:13px;margin:3px 0;cursor:pointer}
    #gz-panel .gz-chk input{accent-color:#00a884}
    #gz-panel .gz-grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 10px}
    #gz-panel .gz-item{display:flex;justify-content:space-between;align-items:center;gap:6px;background:#2a3942;border-radius:6px;padding:4px 8px;
      font-size:12px;margin:3px 0;word-break:break-all}
    #gz-panel .gz-item button{background:none;border:none;color:#f15c6d;cursor:pointer;font-size:13px;flex:0 0 auto}
    #gz-panel .gz-note{font-size:11.5px;color:#8696a0;margin:2px 0}
  `);

  const uiStyle = document.createElement('style');
  uiStyle.id = 'gz-ui-style';
  (document.head || document.documentElement).append(uiStyle);

  // sincroniza ajustes entre abas/molduras
  if (typeof GM_addValueChangeListener === 'function') {
    GM_addValueChangeListener('ui_cfg', (k, o, n, remote) => {
      if (remote && n) { ui = Object.assign({}, UI_DEF, n); renderUiCss(); try { applyRail(); renderPinSec(true); } catch (_) {} }
    });
    GM_addValueChangeListener('priv_tela', (k, o, n, remote) => { if (remote && n) { pTela = lerTela(); renderUiCss(); } });
    GM_addValueChangeListener('priv_sinais', (k, o, n, remote) => { if (remote && n) { try { sinaisMudaram(); } catch (_) {} } });
  }

  // ---------- localizar as áreas do WhatsApp ----------
  function findPane() {
    const side = document.getElementById('side');
    if (!side) return null;
    const tagged = document.querySelector('[data-gz-side]');
    if (tagged && tagged.contains(side)) return tagged;
    if (tagged) tagged.removeAttribute('data-gz-side');
    let p = null;
    try { p = document.querySelector('div.two > div:has(> #side)'); } catch (_) {}
    if (!p) {
      p = side;
      while (p.parentElement && p.parentElement !== document.body) {
        const w = p.getBoundingClientRect().width, pw = p.parentElement.getBoundingClientRect().width;
        if (w > 0 && pw - w > 150) break;
        p = p.parentElement;
      }
    }
    if (!p || p.id === 'app' || p === document.body) return null;
    if (!p.contains(document.getElementById('pane-side')) || p.contains(document.getElementById('main'))) return null;
    p.setAttribute('data-gz-side', '');
    return p;
  }

  const RAIL_KEYS = '[aria-label="Configurações"],[aria-label="Settings"],[aria-label="Conversas"],[aria-label="Chats"]';
  function findSideHead() {
    let best = null;
    for (const h of document.querySelectorAll('header[data-testid="chatlist-header"], [data-gz-head]')) {
      if (h.querySelector(RAIL_KEYS)) continue;                       // é o menu lateral de ícones, não o cabeçalho
      if (!h.querySelector('[data-testid="drawer-title-body"], [data-testid="wa-wordmark"], h1, h2')) continue;
      const r = h.getBoundingClientRect();
      if (r.left < 30 && r.height > 300) continue;
      if (!best || best.contains(h)) best = h;                        // o mais interno
    }
    for (const h of document.querySelectorAll('[data-gz-head]')) if (h !== best) h.removeAttribute('data-gz-head');
    if (!best) return null;
    best.setAttribute('data-gz-head', '');
    const t = best.querySelector('[data-testid="drawer-title-body"]') || best.querySelector('[data-testid="wa-wordmark"]');
    if (t) t.setAttribute('data-gz-title', '');
    return best;
  }

  function findRail() {
    const side0 = document.getElementById('side');
    for (const h of document.querySelectorAll('header')) {
      if (side0 && h.contains(side0)) continue;
      if (h.querySelector('[aria-label="Conversas"],[aria-label="Chats"]') && h.querySelector('[aria-label="Configurações"],[aria-label="Settings"]')) {
        for (const o of document.querySelectorAll('[data-gz-rail]')) if (o !== h) o.removeAttribute('data-gz-rail');
        h.setAttribute('data-gz-rail', '');
        return h;
      }
    }
    const ex = document.querySelector('[data-gz-rail]');
    if (ex && ex.isConnected) {
      if (ex.getBoundingClientRect().width < 160) return ex;
      ex.removeAttribute('data-gz-rail');
    }
    const pane = findPane();
    for (const b of document.querySelectorAll('#app button[aria-label], #app [role="button"][aria-label]')) {
      if (b.closest('#main, #side, [data-gz-side], [data-gz-hidden]')) continue;
      const r = b.getBoundingClientRect();
      if (!(r.width > 15 && r.width < 100 && r.left < 100)) continue;
      let e = b;
      while (e.parentElement && e.parentElement !== document.body && !e.parentElement.contains(pane || document.getElementById('side'))
             && e.parentElement.getBoundingClientRect().width < 130) e = e.parentElement;
      const er = e.getBoundingClientRect();
      if (er.height > innerHeight * 0.5 && er.width < 130 && er.left < 30) { e.setAttribute('data-gz-rail', ''); return e; }
    }
    return null;
  }

  function checkComp(key, elx, dim) {
    if (!elx || !elx.parentElement) return;
    const pr = elx.parentElement.getBoundingClientRect()[dim];
    if (pr < 30) return;
    const ratio = elx.getBoundingClientRect()[dim] / pr;
    if (!comp[key] && ratio < 0.95) { comp[key] = true; renderUiCss(); }
    else if (comp[key] && ratio > 1.05) { comp[key] = false; renderUiCss(); }
  }

  function renderUiCss() {
    const z = ui.sideZoom / 100, hz = ui.headZoom / 100, rz = ui.railZoom / 100;
    const pct = f => (100 / f).toFixed(3) + '%';
    let css = '[data-gz-hidden]{display:none !important;}';
    if (ui.layoutOn) {
      const w = ui.sideW;
      css += `[data-gz-side]{flex:0 0 ${w}px !important;width:${w}px !important;min-width:${w}px !important;max-width:${w}px !important;}`;
      if (z !== 1) css += `#side{zoom:${z};}` + (comp.side ? `#side{width:${pct(z)} !important;height:${pct(z)} !important;}` : '');
      if (hz !== 1) {
        css += `[data-gz-head]{zoom:${hz};}` + (comp.head ? `[data-gz-head]{width:${pct(hz)} !important;}` : '');
        if (ui.headMain) css += `#main > header, header[data-testid="conversation-header"]{zoom:${hz};}` + (comp.mainhead ? `#main > header, header[data-testid="conversation-header"]{width:${pct(hz)} !important;}` : '');
      }
      if (rz !== 1) css += `[data-gz-rail]{zoom:${rz};}` + (comp.rail ? `[data-gz-rail]{height:${pct(rz)} !important;}` : '');
    }
    if (ui.hideBt) css += '#top-header{display:none !important;} div.two{padding-top:0 !important;} #maintenance-popup{top:0 !important;}';
    if (ui.hideTitle) css += '[data-gz-title],[data-testid="wa-wordmark"]{display:none !important;}';
    if (ui.sideHidden) css += '[data-gz-side]{display:none !important;}';
    if (ui.sideHidden || ui.layoutOn) css += '[data-gz-linha]{display:none !important;}'
      + '[data-gz-borda]{border-left-width:0 !important;border-right-width:0 !important;box-shadow:none !important;outline:none !important;}'
      + '[data-gz-lb]::before,[data-gz-la]::after{display:none !important;}';
    for (const s of ui.hiddenSel) css += `${s}:not([id^="gz-"]):not([id^="gz-"] *){display:none !important;}\n`;
    css += cssPriv(pTela);
    uiStyle.textContent = css;
  }

  function zoomChecks() {
    if (!ui.layoutOn || ui.sideHidden) return;
    if (ui.sideZoom !== 100) { const s = document.getElementById('side'); if (s && s.parentElement) checkComp('side', s, 'width'); }
    if (ui.headZoom !== 100) {
      checkComp('head', findSideHead(), 'width');
      if (ui.headMain) checkComp('mainhead', document.querySelector('header[data-testid="conversation-header"], #main > header'), 'width');
    }
    if (ui.railZoom !== 100) checkComp('rail', findRail(), 'height');
  }

  // ---------- alça de largura / ocultar barra ----------
  let handle = null, dragging = false;
  function placeHandle() {
    if (!document.body || !IS_TOP && !document.getElementById('side')) { if (handle) handle.style.display = 'none'; }
    if (!document.body) return;
    if (!handle) {
      handle = el('div', { id: 'gz-handle', title: 'Arraste para ajustar a largura · duplo clique = padrão' });
      handle.addEventListener('mousedown', e => {
        e.preventDefault();
        const pane = findPane();
        if (!pane) return;
        const left = pane.getBoundingClientRect().left;
        dragging = true; handle.classList.add('drag'); document.body.style.cursor = 'ew-resize';
        const mv = ev => {
          ui.sideW = Math.max(200, Math.min(Math.round(innerWidth * 0.75), Math.round(ev.clientX - left)));
          renderUiCss(); placeHandle();
        };
        const up = () => {
          document.removeEventListener('mousemove', mv, true); document.removeEventListener('mouseup', up, true);
          dragging = false; handle.classList.remove('drag'); document.body.style.cursor = ''; saveUi();
        };
        document.addEventListener('mousemove', mv, true); document.addEventListener('mouseup', up, true);
      });
      handle.addEventListener('dblclick', () => { ui.sideW = 340; saveUi(); renderUiCss(); });
      document.body.append(handle);
    }
    const pane = findPane();
    if (!(ui.layoutOn && !ui.sideHidden && pane)) { handle.style.display = 'none'; return; }
    const r = pane.getBoundingClientRect();
    if (r.width < 50) { handle.style.display = 'none'; return; }
    Object.assign(handle.style, { display: '', left: (r.right - 4) + 'px', top: r.top + 'px', height: r.height + 'px' });
  }

  // v1.18.1: com a barra estreitada ou recolhida, sobravam linhas verticais nas posições ORIGINAIS da coluna. São bordas de
  // camadas do WhatsApp (gavetas vazias) que ficam por cima, na largura antiga. Acha pela forma, não por nome interno:
  // tudo que é alto, está fora da lista e da conversa, e tem borda lateral, ou é um fio de até 6 px. Nada de conteúdo é escondido.
  const LINHA_AT = ['data-gz-linha', 'data-gz-borda', 'data-gz-lb', 'data-gz-la'];
  let linhaAt = 0, linhaInfo = [];
  function limparLinha(ja) {
    if (ja !== true && Date.now() - linhaAt < 2400) return;
    linhaAt = Date.now();
    const main = document.getElementById('main'), side = document.getElementById('side'), pane = side && findPane();
    if (!(ui.sideHidden || ui.layoutOn) || !pane) {
      for (const a of LINHA_AT) for (const e of document.querySelectorAll('[' + a + ']')) e.removeAttribute(a);
      return;
    }
    const rail = findRail(), alto = h => h > innerHeight * 0.5, info = [];
    let fila = [[document.getElementById('app') || pane.parentElement, 0]], n = 0;
    while (fila.length && n < 600) {
      const [e, prof] = fila.shift(); n++;
      if (!e || e === pane || (e.id || '').startsWith('gz-')) continue;
      const r = e.getBoundingClientRect(), contem = e.contains(pane) || (main && e.contains(main));
      if (alto(r.height)) {
        const c = getComputedStyle(e);
        if (!contem && e !== rail && r.width > 0 && r.width <= 6) { e.setAttribute('data-gz-linha', ''); info.push(['fio', Math.round(r.left), prof]); continue; }
        if (parseFloat(c.borderLeftWidth) > 0 || parseFloat(c.borderRightWidth) > 0 || (!contem && c.boxShadow !== 'none')) { e.setAttribute('data-gz-borda', ''); info.push(['borda', Math.round(r.left), Math.round(r.right), prof]); }
        for (const [ps, at] of [['::before', 'data-gz-lb'], ['::after', 'data-gz-la']]) {
          const q = getComputedStyle(e, ps);
          if (q.content === 'none' || q.display === 'none' || !alto(parseFloat(q.height))) continue;
          if (parseFloat(q.width) <= 6 || (q.position === 'absolute' && (parseFloat(q.borderLeftWidth) > 0 || parseFloat(q.borderRightWidth) > 0))) { e.setAttribute(at, ''); info.push([ps, Math.round(r.left), prof]); }
        }
      }
      // não entra na conversa nem no menu; só nas camadas e molduras
      if (e !== main && e !== rail && prof < 12 && (alto(r.height) || contem)) for (const f of e.children) fila.push([f, prof + 1]);
    }
    if (info.length) linhaInfo = info.slice(0, 20);
  }

  function toggleSide(force) {
    ui.sideHidden = typeof force === 'boolean' ? force : !ui.sideHidden;
    saveUi(); renderUiCss(); placeHandle(); updateFloating(); limparLinha(true);
    toast(ui.sideHidden ? 'Barra de conversas oculta (Alt+B ou » para mostrar).' : 'Barra de conversas visível.', 1800);
  }

  function updateFloating() {
    if (!document.body) return;
    const hasWA = !!document.getElementById('side');
    const railOk = placeRailbar();
    let b = document.getElementById('gz-showside');
    if (ui.sideHidden && hasWA && !railOk) {
      if (!b) {
        b = el('button', { id: 'gz-showside', text: '»', title: 'Mostrar conversas (Alt+B)' });
        b.addEventListener('click', () => toggleSide(false));
        document.body.append(b);
      }
    } else if (b) b.remove();
    let g = document.getElementById('gz-gear');
    if (railOk && g) { g.remove(); g = null; }
    if (hasWA && !railOk && !g) {
      g = el('button', { id: 'gz-gear', text: '⚙', title: 'Ajustes do WhatsApp (Alt+S)' });
      g.addEventListener('click', () => (stage === 'settings' ? close() : openSettings()));
      document.body.append(g);
    } else if ((!hasWA || railOk) && g) g.remove();
  }

  // ---------- atalhos próprios no menu lateral esquerdo ----------
  GM_addStyle(`
    #gz-railbar{position:fixed;z-index:99996;display:flex;flex-direction:column;gap:6px;align-items:center}
    #gz-railbar button{border:none;border-radius:50%;background:transparent;color:#aebac1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
    #gz-railbar button:hover{background:rgba(134,150,160,.18);color:#e9edef}
    #gz-railbar button.on{color:#00a884;background:rgba(0,168,132,.15)}
    #gz-railbar .sep{width:60%;height:1px;background:rgba(134,150,160,.3);margin:2px 0}
    #gz-railbar svg{width:58%;height:58%}
  `);
  const SVG = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    resp: SVG('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17l.7 1.8 1.8.7-1.8.7L19 22l-.7-1.8-1.8-.7 1.8-.7z"/>'),
    side: SVG('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/>'),
    priv: SVG('<path d="M3 3l18 18"/><path d="M10.6 5.1A10.9 10.9 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6C3.9 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
    pin: SVG('<path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/>'),
    agenda: SVG('<rect x="3" y="5" width="18" height="16" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="3" x2="8" y2="7"/><line x1="16" y1="3" x2="16" y2="7"/>'),
    cfg: SVG('<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="7" cy="18" r="2" fill="currentColor"/>'),
  };

  function placeRailbar() {
    const rail = findRail();
    let bar = document.getElementById('gz-railbar');
    if (!rail || !document.getElementById('side')) { if (bar) bar.style.display = 'none'; return false; }
    if (!bar) {
      bar = el('div', { id: 'gz-railbar' });
      const mk = (id, title, fn) => {
        const b = el('button', { id, title });
        b.innerHTML = ICON[id.replace('gz-rb-', '')];
        b.addEventListener('mousedown', e => e.preventDefault()); // mantém seleção de texto
        b.addEventListener('click', e => { e.stopPropagation(); fn(); });
        return b;
      };
      bar.append(
        mk('gz-rb-resp', 'Reescrever / Responder (Alt+R)', () => (stage === 'closed' ? openMenu() : close())),
        mk('gz-rb-agenda', 'Agenda · Lembretes · Apagadas', () => (stage === 'agenda' ? close() : openAgenda())),
        mk('gz-rb-pin', 'Fixar/desafixar a conversa aberta', () => { const n = currentChatName(); n ? togglePin(n) : toast('Abra uma conversa.'); }),
        mk('gz-rb-priv', 'Privacidade: desfocar (Alt+P)', () => toggleTela()),
        mk('gz-rb-side', 'Ocultar/mostrar conversas (Alt+B)', () => toggleSide()),
        el('div', { cls: 'sep' }),
        mk('gz-rb-cfg', 'Ajustes (Alt+S)', () => (stage === 'settings' ? close() : openSettings())));
      document.body.append(bar);
    }
    const rz = ui.layoutOn ? ui.railZoom / 100 : 1;
    const sz = Math.round(36 * rz);
    for (const b of bar.querySelectorAll('button')) { b.style.width = sz + 'px'; b.style.height = sz + 'px'; }
    bar.querySelector('#gz-rb-priv').classList.toggle('on', !!pTela.on);
    bar.querySelector('#gz-rb-side').classList.toggle('on', !!ui.sideHidden);
    const n = currentChatName();
    bar.querySelector('#gz-rb-pin').classList.toggle('on', !!n && ui.pins.includes(n));
    const r = rail.getBoundingClientRect();
    let lowTop = r.bottom - 8;
    for (const b of rail.querySelectorAll('button, [role="button"]')) {
      const br = b.getBoundingClientRect();
      if (br.height > 0 && br.top > r.top + r.height * 0.5) lowTop = Math.min(lowTop, br.top);
    }
    bar.style.display = 'flex';
    bar.style.left = Math.round(r.left + r.width / 2 - sz / 2) + 'px';
    bar.style.top = Math.max(r.top + r.height * 0.3, lowTop - bar.offsetHeight - 12) + 'px';
    return true;
  }

  // ---------- botões do menu lateral ----------
  const railSeen = new Map();
  const lab = b => (b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
  const railMatch = l => { const s = l.toLowerCase(); return ui.railHide.some(k => s === k || s.includes(k)); };

  function wrapOf(b) {
    let e = b;
    while (e.parentElement && e.parentElement.children.length === 1 && !e.parentElement.matches('header,nav,#app,[data-gz-rail]')) {
      if (e.parentElement.getBoundingClientRect().width > 110) break;
      e = e.parentElement;
    }
    return e;
  }

  function applyRail() {
    const cands = document.querySelectorAll('#app button[aria-label], #app [role="button"][aria-label], #app [role="button"][title], #app a[aria-label]');
    for (const b of cands) {
      if (b.closest('#main, #side, [data-gz-hidden], [id^="gz-"]')) continue;
      const r = b.getBoundingClientRect();
      if (!(r.width > 10 && r.width < 100 && r.left < 100)) continue;
      const l = lab(b);
      if (!l) continue;
      railSeen.set(l, b);
      if (railMatch(l)) { const w = wrapOf(b); w.setAttribute('data-gz-hidden', ''); w.setAttribute('data-gz-label', l); }
    }
    for (const h of document.querySelectorAll('[data-gz-hidden][data-gz-label]')) {
      const l = h.getAttribute('data-gz-label');
      railSeen.set(l, h);
      if (!railMatch(l)) { h.removeAttribute('data-gz-hidden'); h.removeAttribute('data-gz-label'); }
    }
  }

  function setRailHidden(label, hide) {
    const s = label.toLowerCase();
    if (hide) { if (!railMatch(label)) ui.railHide.push(s); }
    else ui.railHide = ui.railHide.filter(k => !(s === k || s.includes(k)));
    saveUi(); applyRail();
  }

  // ---------- fixados extras com aparência nativa ----------
  function currentChatName() {
    const h = document.querySelector('#main header');
    if (!h) return '';
    const s = h.querySelector('span[dir="auto"][title]') || h.querySelector('span[title]') || h.querySelector('span[dir="auto"]');
    return s ? (s.getAttribute('title') || s.textContent || '').trim() : '';
  }
  const rowName = row => { const s = row.querySelector('span[title]'); return s ? s.getAttribute('title').trim() : ''; };
  const ROWS = '#pane-side [role="listitem"], #pane-side [role="row"]';

  // o WhatsApp escuta o clique num elemento interno da linha: o clique é disparado no próprio nome
  // (o mais interno possível), e sobe por todos os elementos até a linha
  // v1.10.4: no Tampermonkey o `window` do script é um invólucro e o Chrome recusa usá-lo como `view` de evento
  // ("Failed to construct 'MouseEvent' … 'view'"). Escolhe uma vez o que o navegador aceita: window, a janela real, ou nada.
  const GZ_VIEW = (() => {
    for (const w of [window, (typeof unsafeWindow !== 'undefined' ? unsafeWindow : null)]) {
      if (!w) continue;
      try { new MouseEvent('click', { view: w }); return w; } catch (_) {}
    }
    return null;
  })();
  function clickRow(target) {
    const r = target.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, view: GZ_VIEW, button: 0, buttons: 1,
      clientX: r.left + Math.min(10, r.width / 2), clientY: r.top + r.height / 2 };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    target.dispatchEvent(new MouseEvent('mousedown', o));
    target.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('click', { ...o, buttons: 0 }));
  }

  function findChatRow(name) {
    for (const s of document.querySelectorAll('#pane-side span[title]')) {
      if (s.getAttribute('title').trim() === name) return s;
    }
    return null;
  }

  function setSearch(box, v) {
    box.focus();
    if (box.isContentEditable) {
      document.execCommand('selectAll');
      if (v) document.execCommand('insertText', false, v); else document.execCommand('delete');
    } else {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(box, v);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  async function openChat(name) {
    if (currentChatName() === name) return;
    let row = findChatRow(name);
    if (row) return clickRow(row);
    const box = document.querySelector('#side [contenteditable="true"], #side input[type="text"], #side input[role="textbox"], #side input');
    if (!box) return toast('Não achei o campo de pesquisa do WhatsApp.');
    setSearch(box, name);
    for (let i = 0; i < 20 && !row; i++) { await sleep(200); row = findChatRow(name); }
    if (!row) { toast(`Não encontrei "${name}". O nome do contato pode ter mudado.`, 4000); return; }
    clickRow(row);
    await sleep(400);
    setSearch(box, '');
    if (document.activeElement === box) box.blur();
  }

  function togglePin(name) {
    if (!name) return;
    if (ui.pins.includes(name)) { ui.pins = ui.pins.filter(p => p !== name); toast(`"${name}" desafixada.`, 1500); }
    else { ui.pins.push(name); toast(`📌 "${name}" fixada no topo.`, 1500); }
    saveUi(); cacheRows(); renderPinSec(true);
    if (rowPin) rowPin.style.display = 'none';
  }
  function pinCurrent() {
    const n = currentChatName();
    if (!n) return toast('Abra a conversa que você quer fixar.');
    if (!ui.pins.includes(n)) togglePin(n); else toast('Já está fixada.');
  }

  // cópia fiel das linhas (mesmo visual do WhatsApp), atualizada sempre que a conversa aparece na lista
  const rowCache = new Map();
  let cacheVer = 0, pinSig = '';
  function cacheRows() {
    if (!ui.pins.length) return;
    for (const row of document.querySelectorAll(ROWS)) {
      const n = rowName(row);
      if (!n || !ui.pins.includes(n)) continue;
      const h = row.innerHTML;
      if (rowCache.get(n) !== h) { rowCache.set(n, h); cacheVer++; }
    }
  }

  function renderPinSec(force) {
    const ps = document.getElementById('pane-side');
    let sec = document.getElementById('gz-pinsec');
    if (!ps || !ps.parentElement || !ui.pins.length) { if (sec) sec.remove(); pinSig = ''; return; }
    const active = currentChatName();
    const sig = JSON.stringify(ui.pins) + '|' + active + '|' + cacheVer;
    if (!force && sec && sec.nextElementSibling === ps && sig === pinSig) return;
    pinSig = sig;
    const scroll = sec ? sec.scrollTop : 0;
    if (!sec) sec = el('div', { id: 'gz-pinsec' });
    if (sec.nextElementSibling !== ps) ps.parentElement.insertBefore(sec, ps);
    sec.textContent = '';
    sec.append(el('div', { cls: 'gz-pinhead' },
      el('span', { text: `📌 Fixadas extras (${ui.pins.length})` }), el('span', { cls: 'gz-sp' }),
      el('button', { cls: 'gz-act', text: '⇤', title: 'Ocultar barra (Alt+B)', onclick: () => toggleSide(true) })));
    for (const n of ui.pins) {
      const row = el('div', { cls: 'gz-prow' + (n === active ? ' active' : '') });
      row.dataset.gzName = n;
      const h = rowCache.get(n);
      if (h) {
        row.innerHTML = h;
        row.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
        row.querySelectorAll('[tabindex]').forEach(x => x.removeAttribute('tabindex'));
      } else {
        row.classList.add('ph');
        row.append(el('div', { cls: 'gz-av', text: ((n.match(/[\p{L}\p{N}]/u) || ['?'])[0]).toUpperCase() }), el('div', { cls: 'gz-nm', text: n }));
      }
      row.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openChat(n); }, true);
      row.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); }, true);
      sec.append(row);
    }
    sec.scrollTop = scroll;
  }

  // alfinete que aparece ao passar o mouse em qualquer conversa
  let rowPin = null, rowPinName = '';
  function ensureRowPin() {
    if (rowPin || !document.body) return;
    rowPin = el('button', { id: 'gz-rowpin' });
    rowPin.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
    rowPin.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); togglePin(rowPinName); });
    document.body.append(rowPin);
  }
  document.addEventListener('mouseover', e => {
    if (picking) return;
    const t = e.target;
    if (!t || !t.closest || t.closest('#gz-rowpin')) return;
    const row = t.closest('#pane-side [role="listitem"], #pane-side [role="row"], #gz-pinsec .gz-prow');
    if (!row) { if (rowPin && !t.closest('#pane-side, #gz-pinsec')) rowPin.style.display = 'none'; return; }
    const name = row.dataset.gzName || rowName(row);
    if (!name) return;
    ensureRowPin();
    rowPinName = name;
    const r = row.getBoundingClientRect();
    const on = ui.pins.includes(name);
    rowPin.textContent = '📌';
    rowPin.classList.toggle('on', on);
    rowPin.title = on ? 'Desafixar do topo' : 'Fixar no topo (sem limite de 3)';
    Object.assign(rowPin.style, { display: 'block', left: (r.right - 32) + 'px', top: (r.top + r.height / 2 - 12) + 'px' });
  }, true);
  document.addEventListener('scroll', () => { if (rowPin) rowPin.style.display = 'none'; }, true);

  // ---------- seletor manual de elementos ----------
  let picking = false, pickTarget = null, pickBox = null;

  function cssPath(node) {
    const parts = [];
    let e = node;
    while (e && e.nodeType === 1 && e !== document.documentElement) {
      if (e === document.body) { parts.unshift('body'); break; }
      if (e.id && /^[A-Za-z][\w-]*$/.test(e.id) && !/\d{4,}/.test(e.id) && !e.id.startsWith('gz-')) { parts.unshift('#' + e.id); break; }
      let s = e.tagName.toLowerCase();
      const cls = [...e.classList].filter(c => /^[A-Za-z][\w-]{2,}$/.test(c) && /[-_]/.test(c) && !/\d{3,}/.test(c)).slice(0, 2);
      if (cls.length) s += '.' + cls.map(c => CSS.escape(c)).join('.');
      else {
        const da = [...e.attributes].find(a => a.name.startsWith('data-') && !a.name.startsWith('data-gz') && a.value && a.value.length < 40 && !/\d{4,}/.test(a.value) && !/["\\]/.test(a.value));
        if (da) s += `[${da.name}="${da.value}"]`;
      }
      const p = e.parentElement;
      if (p) {
        let uniq = false;
        try { uniq = p.querySelectorAll(':scope > ' + s).length === 1; } catch (_) {}
        if (!uniq) {
          const same = [...p.children].filter(c => c.tagName === e.tagName);
          if (same.length > 1) s += `:nth-of-type(${same.indexOf(e) + 1})`;
        }
      }
      parts.unshift(s);
      e = p;
    }
    return parts.join(' > ');
  }

  function drawPick() {
    if (!pickTarget || !pickBox) return;
    const r = pickTarget.getBoundingClientRect();
    Object.assign(pickBox.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    pickBox.dataset.info = `${pickTarget.tagName.toLowerCase()} · ${Math.round(r.width)}×${Math.round(r.height)} · clique = esconder · ↑ bloco maior · Esc sai`;
  }
  function startPicker() {
    close();
    picking = true;
    pickBox = el('div', { id: 'gz-pick' });
    document.body.append(pickBox);
    toast('Passe o mouse sobre o que quer esconder e clique. ↑ seleciona o bloco maior. Esc cancela.', 6000);
  }
  function stopPicker() { picking = false; pickTarget = null; if (pickBox) pickBox.remove(); pickBox = null; }

  document.addEventListener('mouseover', e => {
    if (!picking || !e.target || e.target.closest('.gz-toast, [id^="gz-"]')) return;
    pickTarget = e.target; drawPick();
  }, true);
  for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
    document.addEventListener(t, e => { if (picking) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } }, true);
  }
  document.addEventListener('click', e => {
    if (!picking) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    const t = pickTarget;
    if (!t || t === document.body || t === document.documentElement || t.id === 'app' ||
        t.querySelector('#main, #side') || t.closest('#main footer')) {
      return toast('Esse bloco é grande demais (contém a conversa). Escolha um menor.', 3500);
    }
    const sel = cssPath(t);
    if (!ui.hiddenSel.includes(sel)) ui.hiddenSel.push(sel);
    saveUi(); renderUiCss(); stopPicker();
    toast('Escondido. Para desfazer: Alt+S → Limpeza.', 3500);
  }, true);

  // ---------- remoção automática de barras no topo (Blueticks etc.) ----------
  function bigFrame() {
    let best = null, area = 0;
    for (const f of document.querySelectorAll('iframe')) {
      const r = f.getBoundingClientRect(), a = r.width * r.height;
      if (a > area) { area = a; best = f; }
    }
    return area > innerWidth * innerHeight * 0.4 ? best : null;
  }
  const topAnchor = () => findPane() || document.getElementById('app') || bigFrame();
  const rootAnchor = () => document.getElementById('app') || bigFrame();

  function findTopBars() {
    const anc = topAnchor();
    if (!anc) return [];
    const ancTop = anc.getBoundingClientRect().top;
    const ys = [];
    for (let y = 1; y < Math.min(ancTop, 220); y += 6) ys.push(y);
    const res = new Set();
    for (const y of ys) for (const x of [8, innerWidth * 0.25, innerWidth * 0.5, innerWidth * 0.75, innerWidth - 8]) {
      for (const e of document.elementsFromPoint(x, y)) {
        if (e === document.documentElement || e === document.body || e.closest('[id^="gz-"], .gz-toast')) continue;
        if (e.contains(anc) || anc.contains(e)) continue;
        let t = e;
        while (t.parentElement && t.parentElement !== document.body && !t.parentElement.contains(anc)) t = t.parentElement;
        const r = t.getBoundingClientRect();
        if (r.height > 0 && r.height < 220 && r.bottom <= ancTop + 4 && !t.querySelector('#main, #side')) res.add(t);
      }
    }
    return [...res];
  }

  function autoCleanTop() {
    let n = 0;
    for (let i = 0; i < 3; i++) {
      const bars = findTopBars();
      if (!bars.length) break;
      for (const b of bars) {
        const sel = cssPath(b);
        if (!ui.hiddenSel.includes(sel)) { ui.hiddenSel.push(sel); n++; }
        b.style.setProperty('display', 'none', 'important');
      }
      renderUiCss();
    }
    if (n) { ui.fixTop = true; saveUi(); }
    fixTopGap(true);
    return n;
  }

  function fixTopGap(force) {
    if (!ui.fixTop || (!ui.hiddenSel.length && !force)) return;
    const pane = findPane();
    const root = rootAnchor();
    const app = document.getElementById('app');
    if (pane && app && app.contains(pane) && pane.getBoundingClientRect().top > 2) {
      let e = pane.parentElement;
      while (e && e !== app) {
        const cs = getComputedStyle(e);
        if (parseFloat(cs.paddingTop) > 20) e.style.setProperty('padding-top', '0px', 'important');
        e = e.parentElement;
      }
    }
    if (!root) return;
    const r0 = root.getBoundingClientRect();
    if (r0.top > 2) {
      let e = root;
      while (e) {
        const cs = getComputedStyle(e);
        for (const p of ['margin-top', 'padding-top']) if (parseFloat(cs.getPropertyValue(p)) > 0) e.style.setProperty(p, '0px', 'important');
        if (cs.position !== 'static' && parseFloat(cs.top) > 0) e.style.setProperty('top', '0px', 'important');
        e = e.parentElement;
      }
    }
    const r = root.getBoundingClientRect();
    if (r.top <= 2 && r.height < innerHeight - 4) root.style.setProperty('height', '100vh', 'important');
  }

  // impede que uma exclusão manual esconda botões do próprio script
  function sanitizeSel() {
    let ch = false;
    ui.hiddenSel = ui.hiddenSel.filter(sel => {
      try {
        for (const e of document.querySelectorAll(sel)) if (e.closest('[id^="gz-"]')) { ch = true; return false; }
      } catch (_) { ch = true; return false; }
      return true;
    });
    if (ch) { saveUi(); renderUiCss(); }
  }

  function diagTop() {
    const desc = e => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      return {
        tag: e.tagName.toLowerCase(), id: e.id || undefined,
        cls: (typeof e.className === 'string' ? e.className : '').slice(0, 90) || undefined,
        rect: [r.left, r.top, r.width, r.height].map(Math.round),
        pos: s.position, top: s.top, mt: s.marginTop, pt: s.paddingTop, h: s.height, z: s.zIndex,
        tr: s.transform !== 'none' ? s.transform : undefined, shadow: e.shadowRoot ? true : undefined,
      };
    };
    const d = { frame: IS_TOP ? 'top' : 'iframe', vw: innerWidth, vh: innerHeight };
    d.html = desc(document.documentElement); d.body = desc(document.body);
    d.bodyChildren = [...document.body.children].slice(0, 30).map(desc);
    const app = document.getElementById('app');
    d.app = app ? desc(app) : null;
    d.appChain = []; let e = app && app.parentElement; while (e) { d.appChain.push(desc(e)); e = e.parentElement; }
    d.iframes = [...document.querySelectorAll('iframe')].slice(0, 10).map(f => ({ ...desc(f), src: (f.getAttribute('src') || '').slice(0, 80) }));
    d.atTop = [];
    for (const y of [2, 15, 30, 50, 70]) {
      const seen = new Set();
      for (const x of [10, innerWidth / 2, innerWidth - 40]) for (const el2 of document.elementsFromPoint(x, y).slice(0, 6)) {
        if (seen.has(el2)) continue; seen.add(el2); d.atTop.push({ y, x: Math.round(x), ...desc(el2) });
      }
    }
    d.hiddenSel = ui.hiddenSel;
    d.version = (typeof GM_info !== 'undefined' && GM_info.script) ? GM_info.script.version : '?';
    d.cfg = Object.assign({}, ui, { pins: ui.pins.length });
    d.tags = {};
    for (const a of ['data-gz-side', 'data-gz-rail', 'data-gz-head', 'data-gz-title']) d.tags[a] = [...document.querySelectorAll('[' + a + ']')].slice(0, 3).map(desc);
    d.hiddenRail = [...document.querySelectorAll('[data-gz-hidden]')].map(h => h.getAttribute('data-gz-label'));
    d.railSeen = [...railSeen.keys()];
    d.side = document.getElementById('side') ? desc(document.getElementById('side')) : null;
    d.main = document.getElementById('main') ? desc(document.getElementById('main')) : null;
    d.sideChain = []; let q = document.getElementById('side'); while (q && q.id !== 'app' && d.sideChain.length < 12) { d.sideChain.push(desc(q)); q = q.parentElement; }
    d.errors = gzErrors.slice();
    d.styleLen = uiStyle.textContent.length;
    return d;
  }

  // comunicação com a moldura de cima (caso o Blueticks coloque o WhatsApp dentro de um iframe)
  window.addEventListener('message', e => {
    if (e.origin !== location.origin || !e.data || typeof e.data !== 'object' || !e.data.gzCmd || !e.source) return;
    if (e.data.gzCmd === 'cleanTop') e.source.postMessage({ gzRes: 'cleanTop', v: autoCleanTop() }, e.origin);
    if (e.data.gzCmd === 'diag') e.source.postMessage({ gzRes: 'diag', v: diagTop() }, e.origin);
  });
  function askTop(cmd, fallback) {
    return new Promise(res => {
      if (IS_TOP) return res(fallback);
      const h = e => { if (e.origin === location.origin && e.data && e.data.gzRes === cmd) { window.removeEventListener('message', h); res(e.data.v); } };
      window.addEventListener('message', h);
      try { window.top.postMessage({ gzCmd: cmd }, location.origin); } catch (_) { res(fallback); }
      setTimeout(() => { window.removeEventListener('message', h); res(fallback); }, 1500);
    });
  }

  async function runCleanTop() {
    close();
    const n = autoCleanTop() + (await askTop('cleanTop', 0));
    toast(n ? `Removi ${n} elemento(s) do topo. Para desfazer: Alt+S → Limpeza.`
            : 'Não achei barra para remover. Use "📋 Copiar diagnóstico" e cole na conversa com o Claude.', 6000);
  }
  async function copyDiag() {
    const d = { self: diagTop(), top: await askTop('diag', null) };
    try { await navigator.clipboard.writeText(JSON.stringify(d)); toast('Diagnóstico copiado (só estrutura da tela, sem mensagens). Cole na conversa com o Claude.', 6000); }
    catch (_) { toast('Não consegui copiar. Tente de novo.', 3000); }
  }

  // ---------- painel de ajustes ----------
  function openSettings() {
    const prevScroll = panel && panel.classList.contains('gz-wide') ? panel.scrollTop : 0;
    if (panel) panel.remove();
    stage = 'settings';
    const sec = t => el('div', { cls: 'gz-sec', text: t });
    const chk = (txt, get, set) => {
      const c = el('input', { type: 'checkbox' }); c.checked = get();
      c.addEventListener('change', () => set(c.checked));
      return el('label', { cls: 'gz-chk' }, c, txt);
    };
    const slider = (label, k, min, max, step, unit) => {
      const v = el('span', { cls: 'gz-v', text: ui[k] + unit });
      const r = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
      r.value = ui[k];
      r.addEventListener('input', () => { ui[k] = +r.value; v.textContent = ui[k] + unit; renderUiCss(); placeHandle(); });
      r.addEventListener('change', () => { saveUi(); setTimeout(zoomChecks, 50); });
      return el('div', { cls: 'gz-line' }, el('span', { cls: 'gz-k', text: label }), r, v);
    };
    const btn = (t, f, pri) => el('button', { cls: 'gz-b' + (pri ? ' pri' : ''), text: t, onclick: f });
    const grpCampo = (rotulo, chave, dica, semBotao) => {
      const i = el('input', { cls: 'gz-in', placeholder: dica }); i.value = grpCfg()[chave] || '';
      i.addEventListener('change', () => { grpSet({ [chave]: i.value.trim() }); grpRender(); });
      return el('div', { style: 'margin-top:8px' }, el('div', { cls: 'gz-note', text: rotulo }),
        el('div', { style: 'display:flex;gap:6px;align-items:center' }, i,
          semBotao ? null : el('button', { cls: 'gz-b', text: 'Usar a conversa aberta', style: 'white-space:nowrap', onclick: () => {
            const n = currentChatName(); if (!n) { toast('Abra o grupo antes de clicar.', 3000); return; }
            i.value = n; grpSet({ [chave]: n }); grpRender(); toast('Grupo definido.', 2000); } })));
    };
    const grpCampoPacs = (rotulo, chave, dica) => {
      const i = el('input', { cls: 'gz-in', placeholder: dica }); i.value = pacsCfg()[chave] || '';
      i.addEventListener('change', () => pacsSet({ [chave]: i.value.trim() || dica }));
      return el('div', { style: 'margin-top:8px' }, el('div', { cls: 'gz-note', text: rotulo }),
        el('div', { style: 'display:flex;gap:6px;align-items:center' }, i,
          el('button', { cls: 'gz-b', text: 'Usar a conversa aberta', style: 'white-space:nowrap', onclick: () => {
            const n = currentChatName(); if (!n) { toast('Abra a conversa do bot antes de clicar.', 3000); return; }
            i.value = n; pacsSet({ [chave]: n }); toast('Contato definido.', 2000); } })));
    };
    const preset = (w, z, h, rz) => {
      Object.assign(ui, { sideW: w, sideZoom: z, headZoom: h, railZoom: rz, layoutOn: true, sideHidden: false });
      saveUi(); renderUiCss(); setTimeout(zoomChecks, 50); openSettings();
    };

    applyRail();
    const labels = [...railSeen.keys()].sort((a, b) => a.localeCompare(b));
    const railBox = el('div', { cls: 'gz-grid2' },
      labels.length ? labels.map(l => chk(l, () => railMatch(l), v => setRailHidden(l, v)))
                    : el('div', { cls: 'gz-note', text: 'Nenhum botão encontrado ainda.' }));

    const pinsBox = el('div', {},
      ui.pins.length ? ui.pins.map((p, i) => el('div', { cls: 'gz-item' }, el('span', { text: `${i + 1}. ${p}` }),
        el('span', {},
          i > 0 ? el('button', { text: '↑', title: 'Subir', style: 'color:#8696a0', onclick: () => { [ui.pins[i - 1], ui.pins[i]] = [ui.pins[i], ui.pins[i - 1]]; saveUi(); renderPinSec(true); openSettings(); } }) : null,
          el('button', { text: '×', title: 'Remover', onclick: () => { ui.pins.splice(i, 1); saveUi(); renderPinSec(true); openSettings(); } }))))
        : el('div', { cls: 'gz-note', text: 'Nenhuma. Passe o mouse numa conversa e clique no 📌.' }));

    const selBox = el('div', {},
      ui.hiddenSel.length ? ui.hiddenSel.map((s, i) => el('div', { cls: 'gz-item' }, el('span', { text: s }),
        el('button', { text: 'restaurar', onclick: () => { ui.hiddenSel.splice(i, 1); saveUi(); renderUiCss(); toast('Restaurado. Recarregue a página se não voltar.', 3000); openSettings(); } })))
        : el('div', { cls: 'gz-note', text: 'Nada escondido manualmente.' }));

    panel = el('div', { id: 'gz-panel', cls: 'gz-wide' },
      el('div', { cls: 'gz-h' },
        el('span', {}, '⚙ Ajustes do WhatsApp ', el('span', { cls: 'gz-sub', text: '· Alt+S' })),
        el('button', { cls: 'gz-x', text: '×', title: 'Fechar (Esc)', onclick: close })),

      sec('Privacidade · o que os outros veem'),
      sinaisBox(),

      sec('Privacidade · o que aparece na sua tela (só neste computador)'),
      chk('Desfoque ligado (passe o mouse para ver) · Alt+P', () => pTela.on, v => setTela({ on: v })),
      el('div', { cls: 'gz-grid2' },
        [['nomes', 'Nomes'], ['fotos', 'Fotos'], ['previas', 'Prévias na lista'], ['mensagens', 'Mensagens'], ['campo', 'Campo de digitação'], ['audios', 'Áudios'], ['status', 'Status']]
          .map(([k, t]) => chk(t, () => pTela[k], v => setTela({ [k]: v })))),
      el('div', { cls: 'gz-row' },
        btn('Desativar tudo', () => { Object.keys(PS_DEF).forEach(k => setSinal(k, false)); setTela({ on: false }); openSettings(); }),
        btn('📋 Copiar diagnóstico da privacidade', sinaisCopiarDiag)),

      sec('Tamanho da tela'),
      el('div', { cls: 'gz-row' },
        btn('Compacta', () => preset(270, 85, 70, 80)),
        btn('Média', () => preset(310, 90, 85, 90)),
        btn('Padrão', () => preset(340, 100, 100, 100))),
      chk('Ativar ajustes de largura e zoom', () => ui.layoutOn, v => { ui.layoutOn = v; saveUi(); renderUiCss(); placeHandle(); }),
      slider('Largura barra', 'sideW', 200, 700, 10, ' px'),
      slider('Zoom barra', 'sideZoom', 60, 110, 5, '%'),
      slider('Cabeçalho', 'headZoom', 50, 100, 5, '%'),
      slider('Menu lateral', 'railZoom', 60, 100, 5, '%'),
      chk('Esconder o título "WhatsApp"', () => ui.hideTitle, v => { ui.hideTitle = v; saveUi(); renderUiCss(); }),
      chk('Aplicar o zoom do cabeçalho também no topo da conversa aberta', () => ui.headMain, v => { ui.headMain = v; saveUi(); renderUiCss(); setTimeout(zoomChecks, 50); }),
      el('div', { cls: 'gz-note', text: 'A borda direita da barra também pode ser arrastada (duplo clique = padrão).' }),
      el('div', { cls: 'gz-row' }, btn(ui.sideHidden ? 'Mostrar barra de conversas' : 'Ocultar barra de conversas (Alt+B)', () => { toggleSide(); openSettings(); })),

      sec('Botões do menu lateral (marcado = escondido)'),
      railBox,

      sec('Fixadas extras (sem limite de 3)'),
      pinsBox,
      el('div', { cls: 'gz-row' }, btn('📌 Fixar conversa aberta', () => { pinCurrent(); openSettings(); })),

      sec('Limpeza da tela'),
      el('div', { cls: 'gz-row' }, btn('Aplicar limpeza padrão do menu', () => {
        ui.railHide = UI_DEF.railHide.slice(); ui.hideBt = true; saveUi(); renderUiCss(); applyRail(); openSettings();
      })),
      el('div', { cls: 'gz-row' },
        btn('🔎 Remover barra do topo', runCleanTop),
        btn('🧹 Escolher elemento', startPicker)),
      el('div', { cls: 'gz-row' }, btn('📋 Copiar diagnóstico do topo', copyDiag)),
      selBox,
      chk('Recolher espaço vazio que sobrar no topo', () => ui.fixTop, v => { ui.fixTop = v; saveUi(); }),

      sec('Mensagens e áudios guardados'),
      chk('Guardar as transcrições de áudio (neste computador e na nuvem, 90 dias) — cada áudio é transcrito uma vez só', () => trLigado(), v => GM_setValue('tr_guardar', !!v)),
      chk('Recuperar mensagens apagadas (guarda só as que forem apagadas)', () => ui.antiDelete !== false, v => { ui.antiDelete = v; saveUi(); }),

      sec('Sincronizar os 3 computadores (Supabase)'),
      syncSettingsBox(),

      sec('Base de referência (protocolos, respostas padrão)'),
      kbSettingsBox(),

      sec('Avisos do PACS (mensagens "PACS:" no seu chat)'),
      chk('Avisar quando chegar uma mensagem "PACS:" (notificação sem som + cartão na tela)', () => pacsCfg().on, v => { pacsSet({ on: v }); if (v) pacsPedirPermissao(); }),
      chk('Marcar a conversa como não lida (a bolinha aparece também no celular)', () => pacsCfg().naoLida, v => pacsSet({ naoLida: v })),
      chk('Avisar também o 1º paciente que chega pelo contato do bot (RRG) — um aviso só por período, mesmo que venha pelos dois caminhos', () => pacsCfg().rrg, v => { pacsSet({ rrg: v }); if (v) pacsPedirPermissao(); }),
      grpCampoPacs('Nome do contato do bot (como aparece na lista)', 'rrgNome', 'RRG'),
      el('div', { cls: 'gz-row' }, btn('Testar o aviso', () => pacsAvisar('PACS: 🧪 Teste da Suíte — aviso funcionando.', true)), btn('📋 Copiar diagnóstico dos avisos', pacsCopiarDiag)),
      el('div', { cls: 'gz-note', text: 'Vale só neste computador e só com o WhatsApp Web aberto. As mensagens "PACS:" são os avisos do hospital que o OpenBot publica no seu chat "Mensagem para você mesmo". Nunca envia nada.' }),

      sec('Grupos vigiados (pedidos para laudo e ultrassom)'),
      chk('Vigiar os grupos abaixo e manter a lista de pendentes na tela', () => grpCfg().on, v => { grpSet({ on: v }); if (v) pacsPedirPermissao(); grpRender(); }),
      grpCampo('Grupo dos pedidos — toda FOTO enviada por outra pessoa vira pendente', 'fotoNome', 'Nome exato do grupo'),
      grpCampo('Grupo de agendamento — só mensagens com as palavras abaixo, ou que marcam você', 'palNome', 'Nome exato do grupo'),
      grpCampo('Palavras (separadas por vírgula; basta o começo da palavra)', 'palavras', GRP_KW_PADRAO, true),
      chk('Avisar também quando me marcarem com @ no grupo de agendamento', () => grpCfg().mencao, v => grpSet({ mencao: v })),
      chk('Notificação só de segunda a sexta, das 7h às 18h (fora disso entra só na lista)', () => grpCfg().horario, v => grpSet({ horario: v })),
      chk('Marcar o grupo como não lido de novo, se o WhatsApp já tiver dado como lido', () => grpCfg().naoLida, v => grpSet({ naoLida: v })),
      el('div', { cls: 'gz-row' }, btn('Testar', grpTestar), btn('📋 Copiar diagnóstico dos grupos', grpCopiarDiag)),
      el('div', { cls: 'gz-note', text: 'Só lê a lista de conversas: nunca envia, responde nem reage, e não usa IA. Cada pendente fica na tela até o clique em "Ciente". Vale só neste computador, com o WhatsApp Web aberto e com o grupo na parte visível da lista (deixe os dois perto do topo). Mensagens que chegam com menos de 2 segundos de diferença no mesmo grupo podem passar.' }),

      sec('Botões flutuantes'),
      chk('Mostrar o botão flutuante ✨ (o ✦ do menu lateral continua)', () => !GM_getValue('hide_fab', false), v => GM_setValue('hide_fab', !v)),
      el('div', { cls: 'gz-row' }, btn('Voltar ✨ e painéis à posição padrão', () => {
        GM_setValue('fab_pos', null); GM_setValue('panel_pos', null);
        const f = document.getElementById('gz-fab'); if (f) f.remove();
        toast('Posições restauradas.', 1500); openSettings();
      })),
      el('div', { cls: 'gz-note', text: 'Arraste o ✨ para onde quiser. Os painéis se movem arrastando pelo título (duplo clique no título = posição padrão).' }),

      sec('Tom familiar (esposa, mãe, irmã, amigos)'),
      famSettingsBox(),

      sec('Gemini'),
      chk('Usar a IA pela nuvem (chave só no Supabase; exige a sincronização conectada)', () => !GM_getValue('ia_direct', false), v => GM_setValue('ia_direct', !v)),
      el('div', { cls: 'gz-note', text: `Texto (reescrever, responder, resumir): ${modelName(MODEL_MAIN)} (reserva automática: ${modelName(MODEL_AUDIO)}, depois 3.6 Flash). Áudio: ${modelName(MODEL_TR)} (reserva automática: ${modelName(MODEL_AUDIO)}; no áudio transcrito, "↻ Refazer com…" compara os dois). ${usaNuvem() ? 'Agora: pela nuvem.' : 'Agora: chave deste navegador.'}` }),
      sec('Termos para a transcrição de áudio'),
      trVocabBox(),
      el('div', { cls: 'gz-row' }, btn('Alterar chave da API', () => {
        const k = (prompt('Nova chave da API Gemini:', '') || '').trim();
        if (k) { GM_setValue('gemini_key', k); toast('Chave salva.'); }
      })),
      el('div', { cls: 'gz-note', text: 'Atalhos: Alt+R reescrever · Alt+T transcrever · Alt+B barra · Alt+P desfoque · Alt+S ajustes (Mac: Option).' }));
    panel.addEventListener('keydown', e => e.stopPropagation());
    document.body.append(panel); placePanel();
    panel.scrollTop = prevScroll;
  }

  GM_registerMenuCommand('Ajustes (Alt+S)', () => openSettings());
  GM_registerMenuCommand('Remover barra do topo', () => runCleanTop());
  GM_registerMenuCommand('Copiar diagnóstico', () => copyDiag());
  GM_registerMenuCommand('Modo seguro: desligar ajustes de tamanho', () => {
    ui.layoutOn = false; ui.sideHidden = false; saveUi(); renderUiCss();
    toast('Ajustes de tamanho desligados. Recarregue a página.', 4000);
  });
  GM_registerMenuCommand('Restaurar tudo que foi escondido', () => {
    ui.hiddenSel = []; ui.railHide = []; ui.sideHidden = false; saveUi(); renderUiCss(); applyRail(); updateFloating();
    toast('Tudo restaurado. Recarregue a página para concluir.', 4000);
  });

  // ---------- atalhos ----------
  document.addEventListener('keydown', e => {
    if (picking) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopPicker(); toast('Seleção cancelada.', 1500); }
      else if (e.key === 'ArrowUp' && pickTarget && pickTarget.parentElement && pickTarget.parentElement !== document.body) {
        e.preventDefault(); e.stopPropagation(); pickTarget = pickTarget.parentElement; drawPick();
      }
      return;
    }
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code === 'KeyB') { e.preventDefault(); e.stopPropagation(); toggleSide(); }
    else if (e.code === 'KeyP') {
      e.preventDefault(); e.stopPropagation();
      toggleTela();
    }
    else if (e.code === 'KeyS') { e.preventDefault(); e.stopPropagation(); stage === 'settings' ? close() : openSettings(); }
  }, true);

  // ---------- ciclo ----------
  const gzErrors = [];
  const safe = (nome, f) => { try { return f(); } catch (e) { if (gzErrors.length < 30) gzErrors.push(nome + ': ' + (e && e.message)); } };
  safe('render', renderUiCss);
  setInterval(() => {
    if (!document.body) return;
    safe('pane', findPane); safe('head', findSideHead); safe('rail', findRail);
    if (!dragging) safe('handle', placeHandle);
    safe('zoom', zoomChecks);
    safe('railHide', applyRail);
    safe('cache', cacheRows);
    safe('pins', () => renderPinSec());
    safe('sanitize', sanitizeSel);
    safe('floating', updateFloating);
    safe('topgap', () => fixTopGap());
  }, 800);
  window.addEventListener('resize', () => placeHandle());


  // =====================================================================
  // 12. AGENDA (Outlook/Google via ICS), EVENTOS, LEMBRETES E APAGADAS  (v1.6)
  // =====================================================================
  GM_addStyle(`
    #gz-panel .gz-tabs{display:flex;gap:4px;margin-bottom:8px}
    #gz-panel .gz-tab{flex:1;background:#2a3942;border:1px solid #33444d;color:#aebac1;border-radius:8px;padding:5px;cursor:pointer;font-size:12.5px}
    #gz-panel .gz-tab.on{border-color:#00a884;color:#e9edef}
    #gz-panel .gz-day{margin:10px 0 4px;font-size:12px;font-weight:600;color:#00a884;text-transform:capitalize}
    #gz-panel .gz-ev{display:flex;gap:8px;padding:5px 8px;border-radius:6px;background:#202c33;margin:3px 0;font-size:13px}
    #gz-panel .gz-ev.now{outline:1px solid #00a884}
    #gz-panel .gz-ev .t{flex:0 0 86px;color:#8696a0;font-variant-numeric:tabular-nums}
    #gz-panel .gz-ev .d{flex:1;min-width:0}
    #gz-panel .gz-ev .d small{display:block;color:#8696a0}
    #gz-panel .gz-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:middle}
    #gz-panel .gz-form{display:grid;grid-template-columns:92px 1fr;gap:6px 8px;align-items:center;font-size:13px}
    #gz-panel .gz-form input,#gz-panel .gz-form select,#gz-panel .gz-in{background:#111b21;color:#e9edef;border:1px solid #33444d;border-radius:6px;padding:5px 7px;font:inherit;font-size:13px;width:100%;box-sizing:border-box;color-scheme:dark}
    #gz-panel .gz-del-i{background:#202c33;border-radius:6px;padding:6px 8px;margin:4px 0;font-size:13px}
    #gz-panel .gz-del-i small{color:#8696a0;display:block;margin-bottom:2px}
    .gz-rem{position:fixed;top:16px;right:16px;z-index:100001;width:340px;background:#1f2c33;color:#e9edef;border:1px solid #00a884;border-radius:12px;
      padding:12px;box-shadow:0 8px 28px rgba(0,0,0,.5);font:14px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif}
    .gz-rem .gz-row{display:flex;gap:6px;margin-top:8px}
    .gz-rem button{flex:1;background:#2a3942;border:1px solid #33444d;color:#e9edef;border-radius:8px;padding:6px;cursor:pointer;font-size:12.5px}
    .gz-rem button.pri{background:#00a884;color:#111b21;border-color:#00a884;font-weight:600}
    .gz-del{border-left-color:#f15c6d !important;background:rgba(241,92,109,.10) !important}
  `);
  if (ui.antiDelete === undefined) ui.antiDelete = true;

  const pad2 = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const hm = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const COLORS = ['#00a884', '#53bdeb', '#ffb703', '#f15c6d', '#a78bfa', '#06d6a0'];

  // ---------- fontes de calendário (links ICS ficam fora do diagnóstico) ----------
  const getSources = () => GM_getValue('cal_sources', []);
  const setSources = v => GM_setValue('cal_sources', v);

  function icsDate(v) {
    const m = String(v).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
    if (!m) return new Date(NaN);
    const [, Y, M, D, h = '0', mi = '0', s = '0', z] = m;
    return z ? new Date(Date.UTC(+Y, +M - 1, +D, +h, +mi, +s)) : new Date(+Y, +M - 1, +D, +h, +mi, +s);
  }
  const unesc = s => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');

  function icsParse(txt) {
    const lines = txt.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
    const evs = []; let cur = null;
    for (const ln of lines) {
      if (ln === 'BEGIN:VEVENT') { cur = { exdates: [] }; continue; }
      if (ln === 'END:VEVENT') { if (cur && cur.start && !isNaN(cur.start)) evs.push(cur); cur = null; continue; }
      if (!cur) continue;
      const i = ln.indexOf(':'); if (i < 0) continue;
      const left = ln.slice(0, i), val = ln.slice(i + 1);
      const name = left.split(';')[0];
      if (name === 'DTSTART') { cur.start = icsDate(val); cur.allDay = /VALUE=DATE(?!-)/.test(left) || /^\d{8}$/.test(val); }
      else if (name === 'DTEND') cur.end = icsDate(val);
      else if (name === 'SUMMARY') cur.title = unesc(val);
      else if (name === 'LOCATION') cur.loc = unesc(val);
      else if (name === 'RRULE') cur.rrule = Object.fromEntries(val.split(';').map(x => x.split('=')));
      else if (name === 'EXDATE') val.split(',').forEach(v => cur.exdates.push(icsDate(v).getTime()));
      else if (name === 'RECURRENCE-ID') cur.recId = icsDate(val).getTime();
      else if (name === 'UID') cur.uid = val;
      else if (name === 'STATUS') cur.status = val;
    }
    return evs;
  }

  function expandEvents(evs, from, to) {
    const out = [];
    const overrides = new Set(evs.filter(e => e.recId).map(e => e.uid + '|' + e.recId));
    const sow = d => new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()).getTime();
    const push = (e, t, dur) => { if (t < to && t + dur > from) out.push({ title: e.title || '(sem título)', loc: e.loc, allDay: e.allDay, start: new Date(t), end: new Date(t + dur), src: e.src }); };
    for (const e of evs) {
      if (e.status === 'CANCELLED') continue;
      const dur = e.end && !isNaN(e.end) ? e.end - e.start : (e.allDay ? 864e5 : 36e5);
      if (e.recId || !e.rrule) { push(e, e.start.getTime(), dur); continue; }
      const r = e.rrule, iv = +(r.INTERVAL || 1), until = r.UNTIL ? icsDate(r.UNTIL) : null, count = r.COUNT ? +r.COUNT : Infinity;
      const days = r.BYDAY && r.FREQ === 'WEEKLY' ? r.BYDAY.split(',').map(x => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(x.slice(-2))) : null;
      const d = new Date(e.start); let n = 0, guard = 0;
      while (guard++ < 20000) {
        if ((until && d > until) || n >= count || d >= to) break;
        let ok = true;
        if (days) ok = days.includes(d.getDay()) && Math.round((sow(d) - sow(e.start)) / 6048e5) % iv === 0;
        if (ok) {
          n++;
          const t = d.getTime();
          if (!e.exdates.includes(t) && !overrides.has(e.uid + '|' + t)) push(e, t, dur);
        }
        if (r.FREQ === 'DAILY') d.setDate(d.getDate() + iv);
        else if (r.FREQ === 'WEEKLY') d.setDate(d.getDate() + (days ? 1 : 7 * iv));
        else if (r.FREQ === 'MONTHLY') d.setMonth(d.getMonth() + iv);
        else if (r.FREQ === 'YEARLY') d.setFullYear(d.getFullYear() + iv);
        else break;
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }

  let calCache = { at: 0, events: [], errors: [] };
  function fetchIcs(url) {
    return new Promise(res => {
      GM_xmlhttpRequest({
        method: 'GET', url: url.replace(/^webcal:\/\//i, 'https://'), timeout: 30000,
        onload: r => res(r.status >= 200 && r.status < 300 && /BEGIN:VCALENDAR/.test(r.responseText) ? { ok: true, txt: r.responseText } : { ok: false, err: 'HTTP ' + r.status }),
        onerror: () => res({ ok: false, err: 'falha de rede' }), ontimeout: () => res({ ok: false, err: 'tempo esgotado' }),
      });
    });
  }
  async function loadCalendars(force) {
    if (!force && Date.now() - calCache.at < 10 * 60e3) return calCache;
    const srcs = getSources();
    const from = new Date(); from.setHours(0, 0, 0, 0);
    const to = new Date(from.getTime() + 8 * 864e5);
    const events = [], errors = [];
    await Promise.all(srcs.map(async (s, i) => {
      const r = await fetchIcs(s.url);
      if (!r.ok) { errors.push(`${s.name}: ${r.err}`); return; }
      const evs = icsParse(r.txt); evs.forEach(e => (e.src = i));
      events.push(...expandEvents(evs, from.getTime(), to.getTime()));
    }));
    events.sort((a, b) => a.start - b.start);
    calCache = { at: Date.now(), events, errors };
    return calCache;
  }

  // ---------- lembretes locais (silenciosos) ----------
  const getRem = () => GM_getValue('reminders', []);
  const setRem = v => GM_setValue('reminders', v);
  function addReminder(at, text, chat) {
    const l = getRem(); l.push({ id: Date.now() + '' + Math.random().toString(36).slice(2, 6), at, text, chat, fired: false });
    setRem(l.sort((a, b) => a.at - b.at));
  }
  function checkReminders() {
    const l = getRem(); let ch = false;
    for (const r of l) {
      if (!r.fired && r.at <= Date.now()) { r.fired = true; ch = true; showReminder(r); }
    }
    const keep = l.filter(r => !r.fired || Date.now() - r.at < 864e5);
    if (ch || keep.length !== l.length) setRem(keep);
  }
  function showReminder(r) {
    if (!document.body) return;
    const box = el('div', { cls: 'gz-rem' },
      el('div', { style: 'font-weight:600;margin-bottom:4px', text: '⏰ Lembrete · ' + hm(new Date(r.at)) }),
      el('div', { text: r.text }),
      r.chat ? el('div', { style: 'color:#8696a0;font-size:12px;margin-top:2px', text: 'Conversa: ' + r.chat }) : null,
      el('div', { cls: 'gz-row' },
        r.chat ? el('button', { cls: 'pri', text: 'Abrir conversa', onclick: () => { openChat(r.chat); box.remove(); } }) : null,
        el('button', { text: 'Adiar 10 min', onclick: () => { addReminder(Date.now() + 10 * 60e3, r.text, r.chat); box.remove(); } }),
        el('button', { text: 'OK', onclick: () => box.remove() })));
    document.body.append(box);
  }

  // ---------- mensagens apagadas (cache só na memória da aba) ----------
  const msgCache = new Map();
  const prevCache = new Map();
  const deletedLog = [];
  const DEL_RE = /(esta mensagem foi apagada|mensagem apagada|você apagou esta mensagem|this message was deleted|you deleted this message)/i;
  // a bolha apagada pode vir com o aviso no lugar do texto; sem este teste, o aviso era guardado por cima do original
  const DEL_SO = /^\W*(esta mensagem foi apagada|mensagem apagada|você apagou esta mensagem|this message was deleted|you deleted this message)( (por|by) [^\n]{1,60})?\W*$/i;
  function logDeleted(item) {
    if (deletedLog.some(d => d.chat === item.chat && d.text === item.text)) return;
    deletedLog.unshift(item); if (deletedLog.length > 100) deletedLog.pop();
  }
  // v1.17: apagadas guardadas pelo conector (nuvem, 90 dias) — aparecem em qualquer computador sincronizado
  const delNuvem = { itens: [], porChave: new Map(), at: 0, busy: false, erro: '' };
  const delTipo = { image: '📷 Foto', video: '🎬 Vídeo', audio: '🎤 Áudio', voice: '🎤 Áudio', ptt: '🎤 Áudio', document: '📄 Documento', sticker: 'Figurinha', location: '📍 Localização', contact: '👤 Contato', poll: '📊 Enquete' };
  // depois de apagada, a mensagem passa a usar o identificador do AVISO (aviso_chave); por isso os dois entram no índice
  function delIndexar() { delNuvem.porChave = new Map(); for (const x of delNuvem.itens) { delNuvem.porChave.set(x.msg_chave, x); if (x.aviso_chave) delNuvem.porChave.set(x.aviso_chave, x); } }
  async function delCarregar(forcar) {
    if (!ui.antiDelete || !getSb() || delNuvem.busy || (!forcar && Date.now() - delNuvem.at < 60e3)) return;
    delNuvem.busy = true; delNuvem.at = Date.now();
    try {
      const r = await sbReq('GET', '/rest/v1/wa_apagadas?select=msg_chave,aviso_chave,conversa,grupo,autor,tipo,texto,enviada_em,apagada_em,arquivo,arquivo_mime,arquivo_nome,arquivo_kb&order=apagada_em.desc&limit=200', null, await sbToken());
      if (r.status !== 200 || !Array.isArray(r.json)) throw new Error('leitura ' + r.status);
      const tem = new Set(r.json.map(x => x.msg_chave));
      delNuvem.itens = delNuvem.itens.filter(x => x.local && !tem.has(x.msg_chave)).concat(r.json); delIndexar(); delNuvem.erro = '';
    } catch (e) { delNuvem.erro = e.message || 'falha'; }
    delNuvem.busy = false;
  }
  function delArquivoBtn(d) {
    const box = el('div', {});
    if (!d.arquivo && !d.blob) { if (delTipo[d.tipo] && !d.texto) box.append(el('div', { cls: 'gz-note', text: 'O arquivo não tinha sido guardado antes de ser apagado.' })); return box; }
    const b = el('button', { cls: 'gz-b', style: 'margin-top:4px', text: 'Abrir ' + (delTipo[d.tipo] || 'arquivo') + (d.arquivo_kb ? ` (${d.arquivo_kb} KB)` : ''), onclick: async () => {
      b.disabled = true;
      try {
        const sb = getSb(), tok = d.blob ? '' : await sbToken();
        const blob = d.blob || await new Promise((ok, no) => GM_xmlhttpRequest({ method: 'GET', url: sb.url.replace(/\/+$/, '') + '/storage/v1/object/authenticated/wa-apagadas/' + d.arquivo, responseType: 'blob', timeout: 60000,
          headers: { apikey: sb.key, Authorization: 'Bearer ' + tok }, onload: r => (r.status === 200 ? ok(r.response) : no(new Error('arquivo ' + r.status))), onerror: () => no(new Error('sem conexão')), ontimeout: () => no(new Error('demorou demais')) }));
        const mime = d.arquivo_mime || 'application/octet-stream', url = URL.createObjectURL(new Blob([blob], { type: mime }));
        const st = 'max-width:100%;max-height:320px;margin-top:4px;display:block';
        b.replaceWith(mime.startsWith('image/') ? el('img', { src: url, style: st }) : mime.startsWith('audio/') ? el('audio', { src: url, controls: '', style: 'width:100%;margin-top:4px' })
          : mime.startsWith('video/') ? el('video', { src: url, controls: '', style: st }) : el('a', { href: url, download: d.arquivo_nome || 'arquivo', text: '⬇ Salvar ' + (d.arquivo_nome || 'arquivo'), style: 'color:#53bdeb;display:block;margin-top:4px' }));
      } catch (e) { b.disabled = false; toast('Não consegui abrir: ' + e.message, 4000); }
    } });
    box.append(b); return box;
  }
  const delDaNuvem = id => { for (const p of String(id).split('_')) { const x = delNuvem.porChave.get(p); if (x) return x; } return null; };
  function whoOf(r) {
    const id = r.getAttribute('data-id') || '';
    if (id.startsWith('true_')) return 'Eu';
    const pre = r.querySelector('[data-pre-plain-text]');
    const m = pre && (pre.getAttribute('data-pre-plain-text') || '').match(/\]\s*([^:]+):/);
    return m ? m[1].trim() : '';
  }
  function scanMessages() {
    if (!ui.antiDelete) return;
    const chat = currentChatName();
    for (const r of msgRows()) {
      const id = r.getAttribute('data-id'); if (!id) continue;
      const t = r.querySelector('.selectable-text');
      const isDel = !!r.querySelector('[data-icon="recalled"], [data-icon*="revoked"]') || (!t && DEL_RE.test((r.innerText || '').slice(0, 160))) || (!!t && DEL_SO.test((t.innerText || '').trim()));
      if (!isDel) {
        const txt = t ? (t.innerText || '').trim() : '';
        if (txt && (!msgCache.has(id) || msgCache.get(id).text !== txt)) msgCache.set(id, { text: txt, who: whoOf(r), chat, at: Date.now() });
      } else {
        const c = msgCache.get(id);
        if (c && !r.querySelector(':scope > .gz-del')) {
          r.append(el('div', { cls: 'gz-tr gz-del' + (id.startsWith('true_') ? ' out' : '') },
            el('div', { cls: 'gz-tr-h' }, el('span', { text: '🗑️ Mensagem apagada — texto original' })),
            el('div', { text: c.text })));
          logDeleted({ chat: c.chat, who: c.who, text: c.text, at: Date.now() });
        } else if (!c && !r.querySelector(':scope > .gz-del')) {
          const d = delDaNuvem(id);
          if (d) r.append(el('div', { cls: 'gz-tr gz-del' },
            el('div', { cls: 'gz-tr-h' }, el('span', { text: '🗑️ Mensagem apagada — recuperada' })), d.texto ? el('div', { text: d.texto }) : null, delArquivoBtn(d)));
          else if (!id.startsWith('true_')) delCarregar(false);
        }
      }
    }
    if (msgCache.size > 4000) { const k = [...msgCache.keys()].slice(0, 1000); k.forEach(x => msgCache.delete(x)); }
    for (const row of document.querySelectorAll(ROWS)) {
      const sp = [...row.querySelectorAll('span[title]')];
      if (sp.length < 2) continue;
      const name = sp[0].getAttribute('title').trim();
      const pv = sp[sp.length - 1].getAttribute('title').trim();
      if (!pv || pv === name) continue;
      if (DEL_RE.test(pv)) {
        const old = prevCache.get(name);
        if (old && !DEL_RE.test(old)) { logDeleted({ chat: name, who: '', text: old, at: Date.now(), preview: true }); prevCache.set(name, pv); }
      } else prevCache.set(name, pv);
    }
  }

  // ---------- painel Agenda / Lembretes / Apagadas ----------
  let agTab = 'agenda', agQuote = '';
  function openAgenda(tab) {
    if (tab) agTab = tab;
    const q = outsideSelection(); if (q) agQuote = q;
    if (panel) panel.remove();
    stage = 'agenda';
    const tabs = el('div', { cls: 'gz-tabs' },
      [['agenda', '📅 Agenda'], ['rem', '⏰ Lembretes'], ['del', '🗑️ Apagadas']].map(([k, t]) =>
        el('button', { cls: 'gz-tab' + (agTab === k ? ' on' : ''), text: t, onmousedown: e => e.preventDefault(), onclick: () => openAgenda(k) })));
    const body = el('div', {});
    panel = el('div', { id: 'gz-panel', cls: 'gz-wide' },
      el('div', { cls: 'gz-h' },
        el('span', {}, '📅 Agenda ', el('span', { cls: 'gz-sub', text: '· Outlook + Google' })),
        el('button', { cls: 'gz-x', text: '×', title: 'Fechar (Esc)', onclick: close })),
      tabs, body);
    panel.addEventListener('keydown', e => e.stopPropagation());
    document.body.append(panel); placePanel();
    if (agTab === 'agenda') renderAgendaTab(body);
    else if (agTab === 'rem') renderRemTab(body);
    else renderDelTab(body);
  }

  async function renderAgendaTab(body, force) {
    const srcs = getSources();
    body.textContent = '';
    body.append(el('div', { cls: 'gz-row' },
      el('button', { cls: 'gz-b pri', text: '＋ Evento a partir da conversa', onmousedown: e => e.preventDefault(), onclick: () => eventFromChat(agQuote) }),
      el('button', { cls: 'gz-b', text: '↻ Atualizar', onclick: () => renderAgendaTab(body, true) })));
    if (agQuote) body.append(el('div', { cls: 'gz-note', text: 'Usando o trecho selecionado: "' + agQuote.slice(0, 80) + (agQuote.length > 80 ? '…' : '') + '"' }));
    if (!srcs.length) {
      body.append(el('div', { cls: 'gz-note', style: 'margin-top:10px', text: 'Nenhum calendário conectado. Adicione abaixo o link ICS do Outlook e/ou do Google.' }));
      body.append(calSourcesBox(body));
      return;
    }
    const wait = el('div', { cls: 'gz-msg', text: 'Carregando calendários…' });
    body.append(wait);
    const c = await loadCalendars(force);
    wait.remove();
    for (const er of c.errors) body.append(el('div', { cls: 'gz-msg gz-err', text: '⚠️ ' + er }));
    const now = Date.now();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (let i = 0; i < 7; i++) {
      const d0 = new Date(today.getTime() + i * 864e5), d1 = new Date(d0.getTime() + 864e5);
      const evs = c.events.filter(e => e.start < d1 && e.end > d0);
      const lbl = i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : d0.toLocaleDateString('pt-BR', { weekday: 'long' });
      body.append(el('div', { cls: 'gz-day', text: `${lbl} · ${d0.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}` }));
      if (!evs.length) { body.append(el('div', { cls: 'gz-note', text: 'Livre' })); continue; }
      for (const e of evs) {
        const s = srcs[e.src] || {};
        body.append(el('div', { cls: 'gz-ev' + (e.start <= now && e.end > now ? ' now' : '') },
          el('span', { cls: 't', text: e.allDay ? 'dia todo' : `${hm(e.start)}–${hm(e.end)}` }),
          el('span', { cls: 'd' },
            el('span', { cls: 'gz-dot', style: 'background:' + COLORS[e.src % COLORS.length], title: s.name || '' }), e.title,
            e.loc ? el('small', { text: '📍 ' + e.loc }) : null)));
      }
    }
    body.append(el('div', { cls: 'gz-note', style: 'margin-top:8px', text: `Atualizado às ${hm(new Date(c.at))} · atualiza sozinho a cada 10 min.` }));
    const det = el('details', { style: 'margin-top:8px' }, el('summary', { style: 'cursor:pointer;color:#8696a0;font-size:12.5px', text: 'Calendários conectados (' + srcs.length + ')' }));
    det.append(calSourcesBox(body));
    body.append(det);
  }

  function calSourcesBox(body) {
    const box = el('div', {});
    const srcs = getSources();
    srcs.forEach((s, i) => box.append(el('div', { cls: 'gz-item' },
      el('span', {}, el('span', { cls: 'gz-dot', style: 'background:' + COLORS[i % COLORS.length] }), s.name + ' · ' + s.url.replace(/^(https?:\/\/[^/]+).*/, '$1/…')),
      el('button', { text: 'remover', onclick: () => { const l = getSources(); l.splice(i, 1); setSources(l); calCache.at = 0; renderAgendaTab(body, true); } }))));
    const nm = el('input', { cls: 'gz-in', placeholder: 'Nome (ex.: Outlook, Google)' });
    const url = el('input', { cls: 'gz-in', placeholder: 'Link ICS (https://… .ics) — fica salvo só neste navegador' });
    box.append(el('div', { style: 'display:grid;gap:6px;margin-top:6px' }, nm, url,
      el('button', { cls: 'gz-b pri', text: 'Adicionar calendário', onclick: () => {
        const u = url.value.trim();
        if (!/^(https?|webcal):\/\//i.test(u)) return toast('Cole o link completo (começa com https:// ou webcal://).');
        const l = getSources(); l.push({ name: nm.value.trim() || ('Calendário ' + (l.length + 1)), url: u }); setSources(l);
        calCache.at = 0; renderAgendaTab(body, true);
      } })),
      el('div', { cls: 'gz-note', text: 'Outlook: outlook.live.com › Configurações › Calendário › Calendários compartilhados › Publicar um calendário › "Pode exibir todos os detalhes" › Publicar › copie o link ICS.' }),
      el('div', { cls: 'gz-note', text: 'Google: calendar.google.com › Configurações › (seu calendário) › Integrar agenda › "Endereço secreto no formato iCal".' }));
    return box;
  }

  function renderRemTab(body) {
    body.textContent = '';
    const l = getRem().filter(r => !r.fired);
    if (!l.length) body.append(el('div', { cls: 'gz-note', text: 'Nenhum lembrete pendente. Crie pelo "＋ Evento a partir da conversa".' }));
    for (const r of l) body.append(el('div', { cls: 'gz-item' },
      el('span', { text: `${new Date(r.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · ${r.text}${r.chat ? ' · ' + r.chat : ''}` }),
      el('button', { text: 'remover', onclick: () => { setRem(getRem().filter(x => x.id !== r.id)); renderRemTab(body); } })));
  }

  function renderDelTab(body) {
    body.textContent = '';
    body.append(chkInline('Guardar mensagens para recuperar apagadas', () => ui.antiDelete, v => { ui.antiDelete = v; saveUi(); }));
    const nu = el('div', {});
    const desenhar = () => {
      nu.textContent = '';
      nu.append(el('div', { cls: 'gz-sec', text: 'Recuperadas (90 dias)' }));
      nu.append(el('div', { cls: 'gz-note', text: delEstado() }));
      if (!getSb()) nu.append(el('div', { cls: 'gz-note', text: 'Sincronização desligada neste computador: o que for apagado aparece só aqui e some ao fechar a aba. Conecte em Ajustes (Alt+S) para guardar.' }));
      if (delNuvem.erro) nu.append(el('div', { cls: 'gz-note', text: '⚠️ Não consegui ler a nuvem: ' + delNuvem.erro }));
      if (!delNuvem.itens.length && !delNuvem.erro) nu.append(el('div', { cls: 'gz-note', text: 'Nenhuma mensagem apagada guardada ainda (ou carregando).' }));
      for (const d of delNuvem.itens) nu.append(el('div', { cls: 'gz-del-i' },
        el('small', { text: `Apagada ${new Date(d.apagada_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · ${d.conversa || '?'}${d.grupo && d.autor ? ' · ' + d.autor : ''}${delTipo[d.tipo] ? ' · ' + delTipo[d.tipo] : ''}` }),
        d.texto ? el('div', { text: d.texto }) : null, delArquivoBtn(d),
        d.conversa ? el('button', { cls: 'gz-b', style: 'margin-top:4px', text: 'Abrir conversa', onclick: () => { close(); openChat(d.conversa); } }) : null));
    };
    desenhar(); body.append(nu);
    delCarregar(true).then(() => { if (nu.isConnected) desenhar(); });
    body.append(el('div', { cls: 'gz-sec', text: 'Vistas nesta aba' }), el('div', { cls: 'gz-note', text: 'O que apareceu na tela enquanto esta aba estava aberta. Some ao fechar a aba.' }));
    if (!deletedLog.length) body.append(el('div', { cls: 'gz-note', style: 'margin-top:8px', text: 'Nenhuma mensagem apagada detectada nesta sessão.' }));
    for (const d of deletedLog) body.append(el('div', { cls: 'gz-del-i' },
      el('small', { text: `${hm(new Date(d.at))} · ${d.chat || '?'}${d.who ? ' · ' + d.who : ''}${d.preview ? ' · (pela prévia da lista)' : ''}` }),
      el('div', { text: d.text }),
      d.chat ? el('button', { cls: 'gz-b', style: 'margin-top:4px', text: 'Abrir conversa', onclick: () => { close(); openChat(d.chat); } }) : null));
  }
  function chkInline(txt, get, set) {
    const c = el('input', { type: 'checkbox' }); c.checked = get();
    c.addEventListener('change', () => set(c.checked));
    return el('label', { cls: 'gz-chk' }, c, txt);
  }

  // ---------- criar evento a partir da conversa ----------
  function eventFromChat(quote) {
    const chat = currentChatName();
    stage = 'loading';
    shell('· lendo a conversa', el('div', { cls: 'gz-msg', text: 'Identificando data, hora e assunto…' }));
    panel.querySelector('.gz-h span').firstChild.textContent = '📅 Novo evento ';
    const now = new Date();
    const base = quote ? `TRECHO:\n${quote}` : `CONVERSA (últimas mensagens):\n${getContext(15) || '(vazia)'}`;
    const sys = 'Você extrai compromissos de conversas de WhatsApp de um médico radiologista brasileiro. Responda SOMENTE com JSON válido, sem texto extra.';
    const prompt = `Agora: ${now.toLocaleString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })} (fuso America/Sao_Paulo).
${base}

Extraia o compromisso mais provável mencionado (o mais recente). JSON:
{"titulo":"curto, até 60 caracteres","data":"AAAA-MM-DD","hora":"HH:MM ou vazio se não houver","duracao_min":número (padrão 60),"local":"ou vazio","notas":"1 frase de contexto, sem dados sensíveis desnecessários"}
Se a data for relativa (amanhã, sexta), converta. Se não houver data, use a data de amanhã e deixe hora vazia.`;
    gemini(sys, [{ text: prompt }], (err, out) => {
      if (stage === 'closed') return;
      let ev = { titulo: chat ? 'Retorno: ' + chat : 'Compromisso', data: ymd(new Date(now.getTime() + 864e5)), hora: '', duracao_min: 60, local: '', notas: '' };
      if (!err) { try { Object.assign(ev, JSON.parse((out.match(/\{[\s\S]*\}/) || ['{}'])[0])); } catch (_) {} }
      eventForm(ev, chat, err);
    });
  }

  function eventForm(ev, chat, err) {
    stage = 'result';
    const titulo = el('input', { value: ev.titulo || '' });
    const data = el('input', { type: 'date', value: ev.data || ymd(new Date()) });
    const hora = el('input', { type: 'time', value: ev.hora || '' });
    const dur = el('select', {}, [['15', '15 min'], ['30', '30 min'], ['45', '45 min'], ['60', '1 h'], ['90', '1 h 30'], ['120', '2 h'], ['240', '4 h'], ['dia', 'Dia inteiro']]
      .map(([v, t]) => el('option', { value: v, text: t })));
    dur.value = ev.hora ? (['15', '30', '45', '60', '90', '120', '240'].includes(String(ev.duracao_min)) ? String(ev.duracao_min) : '60') : 'dia';
    const local = el('input', { value: ev.local || '' });
    const notas = el('input', { value: ev.notas || '' });
    const lemb = el('select', {}, [['none', 'Sem lembrete'], ['0', 'Na hora'], ['10', '10 min antes'], ['30', '30 min antes'], ['60', '1 h antes'], ['1440', '1 dia antes']]
      .map(([v, t]) => el('option', { value: v, text: t })));
    lemb.value = 'none';
    const read = () => {
      const allDay = dur.value === 'dia' || !hora.value;
      const [Y, M, D] = data.value.split('-').map(Number);
      const [h, mi] = (hora.value || '08:00').split(':').map(Number);
      const s = new Date(Y, M - 1, D, allDay ? 0 : h, allDay ? 0 : mi);
      const e = allDay ? new Date(Y, M - 1, D + 1) : new Date(s.getTime() + (+dur.value || 60) * 60e3);
      return { allDay, s, e, t: titulo.value.trim() || 'Compromisso', loc: local.value.trim(), notes: notas.value.trim() };
    };
    const iso = d => `${ymd(d)}T${hm(d)}:00`;
    const gfmt = (d, allDay) => allDay ? ymd(d).replace(/-/g, '') : `${ymd(d).replace(/-/g, '')}T${hm(d).replace(':', '')}00`;
    let remDone = false;
    const doRem = x => {
      if (lemb.value === 'none' || remDone) return;
      remDone = true;
      const base = x.allDay ? new Date(x.s.getTime() + 8 * 36e5) : x.s;
      addReminder(base.getTime() - (+lemb.value) * 60e3, x.t, chat);
      toast('⏰ Lembrete criado no WhatsApp.', 1800);
    };
    const outlook = () => {
      const x = read();
      const p = new URLSearchParams({ path: '/calendar/action/compose', rru: 'addevent', subject: x.t, startdt: x.allDay ? ymd(x.s) : iso(x.s), enddt: x.allDay ? ymd(x.e) : iso(x.e), location: x.loc, body: x.notes });
      if (x.allDay) p.set('allday', 'true');
      window.open('https://outlook.live.com/calendar/0/deeplink/compose?' + p.toString(), '_blank');
      doRem(x);
    };
    const google = () => {
      const x = read();
      const p = new URLSearchParams({ action: 'TEMPLATE', text: x.t, dates: `${gfmt(x.s, x.allDay)}/${gfmt(x.e, x.allDay)}`, ctz: 'America/Sao_Paulo', location: x.loc, details: x.notes });
      window.open('https://calendar.google.com/calendar/render?' + p.toString(), '_blank');
      doRem(x);
    };
    shell('· confira e escolha onde salvar',
      err ? el('div', { cls: 'gz-msg gz-err', text: 'Não consegui ler a conversa (' + err + '). Preencha manualmente.' }) : null,
      el('div', { cls: 'gz-form' },
        el('span', { text: 'Título' }), titulo,
        el('span', { text: 'Data' }), data,
        el('span', { text: 'Hora' }), hora,
        el('span', { text: 'Duração' }), dur,
        el('span', { text: 'Local' }), local,
        el('span', { text: 'Notas' }), notas,
        el('span', { text: 'Lembrete aqui' }), lemb),
      el('div', { cls: 'gz-note', style: 'margin-top:6px', text: 'Outlook/Google abrem com o evento preenchido: confira e clique em Salvar lá.' }),
      el('div', { cls: 'gz-row' },
        el('button', { cls: 'gz-b pri', text: 'Abrir no Outlook', onclick: outlook }),
        el('button', { cls: 'gz-b pri', text: 'Abrir no Google', onclick: google })),
      el('div', { cls: 'gz-row' },
        el('button', { cls: 'gz-b', text: 'Só lembrete aqui', onclick: () => { if (lemb.value === 'none') lemb.value = '0'; doRem(read()); close(); } }),
        el('button', { cls: 'gz-b', text: 'Voltar à agenda', onclick: () => openAgenda('agenda') })));
    panel.querySelector('.gz-h span').firstChild.textContent = '📅 Novo evento ';
    titulo.focus();
  }

  GM_registerMenuCommand('Agenda / Lembretes / Apagadas', () => openAgenda());
  setInterval(() => {
    if (!document.body) return;
    safe('lembretes', checkReminders);
    safe('apagadas', scanMessages);
    safe('linha', limparLinha);
  }, 2000);
  setInterval(() => { if (getSources().length) loadCalendars(false).catch(() => {}); }, 10 * 60e3);


  // =====================================================================
  // 13. BASE DE REFERÊNCIA, ORIENTAÇÃO DA IA E ELEMENTOS MÓVEIS  (v1.7)
  // =====================================================================
  function makeDraggable(node, key) {
    node.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      const st = { x: e.clientX, y: e.clientY, r: node.getBoundingClientRect() };
      let moved = false;
      const mv = ev => {
        const dx = ev.clientX - st.x, dy = ev.clientY - st.y;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        Object.assign(node.style, {
          left: Math.max(0, Math.min(innerWidth - st.r.width, st.r.left + dx)) + 'px',
          top: Math.max(0, Math.min(innerHeight - st.r.height, st.r.top + dy)) + 'px', right: 'auto', bottom: 'auto' });
      };
      const up = () => {
        document.removeEventListener('mousemove', mv, true); document.removeEventListener('mouseup', up, true);
        if (moved) { const r = node.getBoundingClientRect(); GM_setValue(key, { x: r.left, y: r.top }); node.dataset.moved = '1'; setTimeout(() => delete node.dataset.moved, 60); }
      };
      document.addEventListener('mousemove', mv, true); document.addEventListener('mouseup', up, true);
    });
  }

  // caixas de texto crescem sozinhas conforme o conteúdo
  function autoGrow(ta) {
    if (!ta || !ta.isConnected) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight + 4, innerHeight * 0.62) + 'px';
  }
  document.addEventListener('input', e => { if (e.target && e.target.matches && e.target.matches('#gz-panel textarea')) autoGrow(e.target); }, true);

  function placePanel() {
    if (!panel) return;
    panel.querySelectorAll('textarea').forEach(t => { autoGrow(t); requestAnimationFrame(() => autoGrow(t)); });
    const p = GM_getValue('panel_pos', null);
    if (p) {
      const w = panel.offsetWidth;
      Object.assign(panel.style, { left: Math.max(0, Math.min(innerWidth - w, p.x)) + 'px', top: Math.max(0, Math.min(innerHeight - 120, p.y)) + 'px', right: 'auto', bottom: 'auto', maxHeight: (innerHeight - Math.max(0, p.y) - 10) + 'px', overflow: 'auto' });
    }
    const h = panel.querySelector('.gz-h');
    if (!h || h.dataset.drag) return;
    h.dataset.drag = '1'; h.style.cursor = 'move'; h.title = 'Arraste para mover · duplo clique = posição padrão';
    h.addEventListener('mousedown', e => {
      if (e.target.closest('button') || e.button !== 0) return;
      e.preventDefault();
      const r = panel.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
      const mv = ev => Object.assign(panel.style, {
        left: Math.max(0, Math.min(innerWidth - r.width, ev.clientX - ox)) + 'px',
        top: Math.max(0, Math.min(innerHeight - 60, ev.clientY - oy)) + 'px', right: 'auto', bottom: 'auto' });
      const up = () => {
        document.removeEventListener('mousemove', mv, true); document.removeEventListener('mouseup', up, true);
        const rr = panel.getBoundingClientRect(); GM_setValue('panel_pos', { x: rr.left, y: rr.top });
      };
      document.addEventListener('mousemove', mv, true); document.addEventListener('mouseup', up, true);
    });
    h.addEventListener('dblclick', e => {
      if (e.target.closest('button')) return;
      GM_setValue('panel_pos', null);
      Object.assign(panel.style, { left: '', top: '', right: '', bottom: '', maxHeight: '', overflow: '' });
    });
  }

  // linha "orientar a IA e refazer" nos resultados
  function orientRow(onGo) {
    const inp = el('input', { cls: 'gz-in', placeholder: 'Orientar a IA e refazer — ex.: "mais curto", "diga que vejo amanhã cedo", "não cite nomes"' });
    const go = () => { const v = inp.value.trim(); if (v) onGo(v); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    return el('div', { style: 'display:flex;gap:6px;margin-top:8px' }, inp,
      el('button', { cls: 'gz-b', style: 'flex:0 0 auto', text: '↻ Refazer', onclick: go }));
  }

  // ---------- base de referência (Google Docs / qualquer link de texto) ----------
  const getKb = () => GM_getValue('kb_sources', []);
  const setKb = v => GM_setValue('kb_sources', v);
  let kbCache = { at: 0, text: '', errors: [], loading: null };
  function kbUrl(u) {
    const m = u.match(/docs\.google\.com\/document\/d\/(?!e\/)([\w-]+)/);
    if (m) return `https://docs.google.com/document/d/${m[1]}/export?format=txt`;
    const g = u.match(/docs\.google\.com\/spreadsheets\/d\/(?!e\/)([\w-]+)/);
    if (g) return `https://docs.google.com/spreadsheets/d/${g[1]}/export?format=csv`;
    return u.replace(/^webcal:/i, 'https:');
  }
  function fetchText(url) {
    return new Promise(res => GM_xmlhttpRequest({
      method: 'GET', url, timeout: 30000,
      onload: r => {
        if (r.status < 200 || r.status >= 300) return res({ ok: false, err: 'HTTP ' + r.status + (r.status === 401 || r.status === 403 ? ' (o link precisa estar como "Qualquer pessoa com o link")' : '') });
        let t = r.responseText || '';
        if (/<html[\s>]/i.test(t.slice(0, 2000))) {
          if (/accounts\.google\.com|ServiceLogin/i.test(t)) return res({ ok: false, err: 'pediu login: compartilhe como "Qualquer pessoa com o link: Leitor"' });
          const d = new DOMParser().parseFromString(t, 'text/html');
          d.querySelectorAll('script,style').forEach(x => x.remove());
          d.querySelectorAll('p,div,li,h1,h2,h3,h4,tr,br').forEach(x => x.append('\n'));
          t = (d.body ? d.body.textContent : t).replace(/\n{3,}/g, '\n\n');
        }
        res({ ok: true, txt: t.trim() });
      },
      onerror: () => res({ ok: false, err: 'falha de rede' }), ontimeout: () => res({ ok: false, err: 'tempo esgotado' }),
    }));
  }
  function loadKb(force) {
    const srcs = getKb();
    if (!srcs.length) { kbCache = { at: Date.now(), text: '', errors: [], loading: null }; return Promise.resolve(kbCache); }
    if (!force && Date.now() - kbCache.at < 30 * 60e3) return Promise.resolve(kbCache);
    if (kbCache.loading) return kbCache.loading;
    kbCache.loading = (async () => {
      const parts = [], errors = [];
      await Promise.all(srcs.map(async s => {
        const r = await fetchText(kbUrl(s.url));
        if (!r.ok) errors.push(`${s.name}: ${r.err}`); else parts.push(`### ${s.name}\n${r.txt}`);
      }));
      kbCache = { at: Date.now(), text: parts.join('\n\n').slice(0, 80000), errors, loading: null };
      return kbCache;
    })();
    return kbCache.loading;
  }
  function kbBlock() {
    if (GM_getValue('kb_off', false) || !kbCache.text) return '';
    return `BASE DE REFERÊNCIA DO DR. GASPAR (protocolos, rotinas e respostas padrão do serviço). Use apenas o que for pertinente à conversa; prefira estas informações e redações; não invente além delas:\n<<<\n${kbCache.text}\n>>>\n\n`;
  }
  function kbSettingsBox() {
    const box = el('div', {});
    const draw = () => {
      box.textContent = '';
      box.append(chkInline('Usar a base de referência ao reescrever e responder', () => !GM_getValue('kb_off', false), v => GM_setValue('kb_off', !v)));
      const srcs = getKb();
      srcs.forEach((s, i) => box.append(el('div', { cls: 'gz-item' },
        el('span', { text: s.name + ' · ' + s.url.replace(/^(https?:\/\/[^/]+\/[^/]+\/[^/]+\/).*/, '$1…') }),
        el('button', { text: 'remover', onclick: () => { const l = getKb(); l.splice(i, 1); setKb(l); loadKb(true).then(draw); } }))));
      const st = el('div', { cls: 'gz-note', text: srcs.length ? (kbCache.text ? `Carregada: ${kbCache.text.length.toLocaleString('pt-BR')} caracteres · ${hm(new Date(kbCache.at))}` : 'Ainda não carregada.') : 'Nenhuma fonte. Recomendado: um Google Docs com seus protocolos e respostas padrão.' });
      box.append(st);
      kbCache.errors.forEach(er => box.append(el('div', { cls: 'gz-msg gz-err', text: '⚠️ ' + er })));
      const nm = el('input', { cls: 'gz-in', placeholder: 'Nome (ex.: Protocolos TC, Respostas padrão)' });
      const url = el('input', { cls: 'gz-in', placeholder: 'Link do Google Docs/Planilhas (compartilhado: "Qualquer pessoa com o link: Leitor")' });
      box.append(el('div', { style: 'display:grid;gap:6px;margin-top:6px' }, nm, url,
        el('div', { cls: 'gz-row', style: 'margin-top:0' },
          el('button', { cls: 'gz-b pri', text: 'Adicionar fonte', onclick: () => {
            const u = url.value.trim();
            if (!/^https?:\/\//i.test(u)) return toast('Cole o link completo (https://…).');
            const l = getKb(); l.push({ name: nm.value.trim() || ('Fonte ' + (l.length + 1)), url: u }); setKb(l);
            st.textContent = 'Carregando…'; loadKb(true).then(draw);
          } }),
          el('button', { cls: 'gz-b', text: '↻ Recarregar', onclick: () => { st.textContent = 'Carregando…'; loadKb(true).then(draw); } }))),
        el('div', { cls: 'gz-note', text: 'Edite o documento em qualquer computador: os 3 PCs leem a mesma fonte (recarrega a cada 30 min ou no ↻). Não coloque dados de pacientes no documento.' }));
    };
    draw();
    return box;
  }
  // v1.14 — lista de termos que o Gemini Transcribe 1 deve reconhecer e grafar certo (nomes de exames, convênios, siglas)
  function trVocabBox() {
    const ta = el('textarea', { placeholder: TR_VOCAB_DEF.join('\n') });
    ta.value = GM_getValue('tr_vocab', '');
    ta.style.minHeight = '90px';
    ta.addEventListener('change', () => GM_setValue('tr_vocab', ta.value.trim()));
    return el('div', {}, ta,
      el('div', { cls: 'gz-note', text: `Um termo por linha (até 1.000; funciona melhor com até uns 100). Vazio = lista padrão de ${TR_VOCAB_DEF.length} termos de radiologia e convênios (a que aparece em cinza). Serve para nomes de exames, siglas, convênios e nomes da equipe. Não coloque nomes de pacientes. Fica no seu navegador e na sua sincronização, nunca no código.` }));
  }
  function famSettingsBox() {
    const ta = el('textarea', { placeholder: FAM_STYLE_DEF });
    ta.value = GM_getValue('fam_style', '');
    ta.style.minHeight = '90px';
    ta.addEventListener('change', () => GM_setValue('fam_style', ta.value.trim()));
    return el('div', {}, ta,
      el('div', { cls: 'gz-note', text: 'Descreva como você escreve para cada pessoa (ex.: "Mãe: começo com Bom dia Mãe…"). Usado só no tom "Familiar / amigável". Fica no seu navegador e na sua sincronização, nunca no código.' }));
  }
  setTimeout(() => { try { loadKb(); } catch (_) {} }, 4000);
  setInterval(() => { try { loadKb(); } catch (_) {} }, 30 * 60e3);


  // =====================================================================
  // 14. SINCRONIZAÇÃO ENTRE COMPUTADORES (Supabase, só o usuário logado)  (v1.8)
  //   Tabela public.wa_suite_config (RLS: auth.uid() = user_id). Credenciais só no navegador.
  // =====================================================================
  const SYNC_KEYS = ['gemini_key', 'cal_sources', 'kb_sources', 'reminders', 'ui_cfg', 'kb_off', 'use_ctx', 'hide_fab', 'fam_style', 'ia_direct', 'tr_vocab', 'priv_sinais'];
  const LOCAL_LAYOUT = ['layoutOn', 'sideW', 'sideZoom', 'headZoom', 'headMain', 'railZoom', 'sideHidden'];
  const getSb = () => GM_getValue('sb_conn', null);
  const setSb = v => GM_setValue('sb_conn', v);
  let syncState = { busy: false, last: 0, err: '' };

  function sbReq(method, path, body, token) {
    const sb = getSb();
    return new Promise(res => GM_xmlhttpRequest({
      method, url: sb.url.replace(/\/+$/, '') + path, timeout: 20000,
      headers: Object.assign({ apikey: sb.key, 'Content-Type': 'application/json' },
        token ? { Authorization: 'Bearer ' + token } : {},
        method === 'POST' && path.startsWith('/rest/') ? { Prefer: 'resolution=merge-duplicates,return=minimal' } : {}),
      data: body ? JSON.stringify(body) : undefined,
      onload: r => { let j = null; try { j = r.responseText ? JSON.parse(r.responseText) : null; } catch (_) {} res({ status: r.status, json: j }); },
      onerror: () => res({ status: 0, json: null }), ontimeout: () => res({ status: 0, json: null }),
    }));
  }

  async function sbToken() {
    const sb = getSb();
    if (!sb || !sb.refresh) throw new Error('não conectado');
    if (sb.access && sb.exp - Date.now() > 60e3) return sb.access;
    const r = await sbReq('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: sb.refresh });
    if (r.status !== 200 || !r.json || !r.json.access_token) throw new Error('sessão expirada — conecte de novo (' + r.status + ')');
    setSb(Object.assign({}, getSb(), { access: r.json.access_token, refresh: r.json.refresh_token, exp: Date.now() + r.json.expires_in * 1000, uid: r.json.user && r.json.user.id }));
    return r.json.access_token;
  }

  async function sbLogin(url, key, email, password) {
    setSb({ url, key, email });
    const r = await sbReq('POST', '/auth/v1/token?grant_type=password', { email, password });
    if (r.status !== 200 || !r.json || !r.json.access_token) {
      setSb(null);
      throw new Error((r.json && (r.json.error_description || r.json.msg || r.json.message)) || ('falha ' + r.status));
    }
    setSb({ url, key, email, access: r.json.access_token, refresh: r.json.refresh_token, exp: Date.now() + r.json.expires_in * 1000, uid: r.json.user.id });
    GM_setValue('sync_meta', {}); // primeiro contato: o que já está na nuvem prevalece; o que só existe aqui sobe
  }

  const snapOf = k => {
    let v = GM_getValue(k, null);
    if (k === 'ui_cfg' && v && GM_getValue('layout_local', false)) { v = Object.assign({}, v); LOCAL_LAYOUT.forEach(x => delete v[x]); }
    return JSON.stringify(v);
  };

  function markLocalChanges() {
    if (!getSb()) return;
    const meta = GM_getValue('sync_meta', {}), snap = GM_getValue('sync_snap', {});
    let ch = false;
    for (const k of SYNC_KEYS) {
      const s = snapOf(k);
      if (snap[k] === undefined) { snap[k] = s; ch = true; continue; }       // linha de base, sem data (perde para a nuvem)
      if (snap[k] !== s) { snap[k] = s; meta[k] = Date.now(); ch = true; }
    }
    if (ch) { GM_setValue('sync_snap', snap); GM_setValue('sync_meta', meta); }
  }

  function applyPulled(k, v) {
    if (k === 'ui_cfg') {
      const cur = GM_getValue('ui_cfg', {}) || {};
      const merged = Object.assign({}, v || {});
      if (GM_getValue('layout_local', false)) LOCAL_LAYOUT.forEach(x => { if (x in cur) merged[x] = cur[x]; });
      GM_setValue('ui_cfg', merged);
      ui = Object.assign({}, UI_DEF, merged);
      try { renderUiCss(); applyRail(); renderPinSec(true); } catch (_) {}
    } else GM_setValue(k, v);
    if (k === 'priv_sinais') { try { sinaisMudaram(); } catch (_) {} }
    if (k === 'cal_sources') calCache.at = 0;
    if (k === 'kb_sources' || k === 'kb_off') { kbCache.at = 0; loadKb(true); }
  }

  async function syncNow(silent) {
    if (!getSb() || syncState.busy) return;
    syncState.busy = true;
    try {
      markLocalChanges();
      const tok = await sbToken();
      const r = await sbReq('GET', '/rest/v1/wa_suite_config?select=data,updated_at', null, tok);
      if (r.status !== 200) throw new Error('leitura ' + r.status);
      const remote = (r.json && r.json[0] && r.json[0].data) || {};
      const meta = GM_getValue('sync_meta', {}), snap = GM_getValue('sync_snap', {});
      const out = Object.assign({}, remote);
      let push = false;
      for (const k of SYNC_KEYS) {
        const rv = remote[k], lt = meta[k] || 0;
        if (rv && rv.t > lt) {                       // nuvem mais nova → aplica aqui
          applyPulled(k, rv.v);
          meta[k] = rv.t; snap[k] = snapOf(k);
        } else if (!rv || lt > rv.t) {               // local mais novo (ou só existe aqui) → sobe
          const v = GM_getValue(k, null);
          if (v === null && !rv) continue;
          let val = v;
          if (k === 'ui_cfg' && v && GM_getValue('layout_local', false) && rv) {
            val = Object.assign({}, v); LOCAL_LAYOUT.forEach(x => { if (rv.v && x in rv.v) val[x] = rv.v[x]; else delete val[x]; });
          }
          const t = lt || Date.now();
          out[k] = { v: val, t }; meta[k] = t; push = true;
        }
      }
      GM_setValue('sync_meta', meta); GM_setValue('sync_snap', snap);
      if (push) {
        const sb = getSb();
        const w = await sbReq('POST', '/rest/v1/wa_suite_config?on_conflict=user_id', { user_id: sb.uid, data: out, updated_at: new Date().toISOString() }, tok);
        if (w.status >= 300) throw new Error('gravação ' + w.status);
      }
      syncState.last = Date.now(); syncState.err = '';
      if (!silent) toast('☁️ Sincronizado.', 1500);
    } catch (e) {
      syncState.err = e.message || String(e);
      if (!silent) toast('☁️ Sincronização: ' + syncState.err, 5000);
    } finally { syncState.busy = false; }
  }

  function syncSettingsBox() {
    const box = el('div', {});
    const draw = () => {
      box.textContent = '';
      const sb = getSb();
      if (sb && sb.refresh) {
        box.append(el('div', { cls: 'gz-note', text: `Conectado como ${sb.email} · ${syncState.last ? 'última sincronização ' + hm(new Date(syncState.last)) : 'aguardando primeira sincronização'}${syncState.err ? ' · ⚠️ ' + syncState.err : ''}` }));
        box.append(chkInline('Manter largura/zoom/barra só neste computador (o resto sincroniza)', () => GM_getValue('layout_local', false), v => { GM_setValue('layout_local', v); }));
        box.append(el('div', { cls: 'gz-row' },
          el('button', { cls: 'gz-b pri', text: '☁️ Sincronizar agora', onclick: async () => { await syncNow(false); draw(); } }),
          el('button', { cls: 'gz-b', text: 'Desconectar', onclick: () => { setSb(null); draw(); } })));
        box.append(el('div', { cls: 'gz-note', text: 'Sincroniza: chave Gemini, calendários, base de referência, lembretes, fixadas e ajustes. Transcrições de áudio: ficam salvas neste computador e na nuvem por 90 dias. Não sincroniza: mensagens apagadas (ficam só na aba).' }));
        return;
      }
      const url = el('input', { cls: 'gz-in', placeholder: 'Endereço do projeto (https://xxxx.supabase.co)' });
      const key = el('input', { cls: 'gz-in', placeholder: 'Chave pública (anon / publishable) — a mesma da Agenda' });
      const em = el('input', { cls: 'gz-in', placeholder: 'E-mail do login do Supabase', type: 'email' });
      const pw = el('input', { cls: 'gz-in', placeholder: 'Senha (não fica salva)', type: 'password' });
      const msg = el('div', { cls: 'gz-note' });
      box.append(el('div', { style: 'display:grid;gap:6px' }, url, key, em, pw,
        el('button', { cls: 'gz-b pri', text: 'Conectar e sincronizar', onclick: async () => {
          if (!/^https:\/\/[\w-]+\.supabase\.co\/?$/i.test(url.value.trim())) return (msg.textContent = 'Endereço inválido (formato https://xxxx.supabase.co).');
          msg.textContent = 'Conectando…';
          try {
            await sbLogin(url.value.trim(), key.value.trim(), em.value.trim(), pw.value);
            pw.value = '';
            await syncNow(false); draw();
          } catch (e) { msg.textContent = '⚠️ ' + e.message; }
        } }), msg,
        el('div', { cls: 'gz-note', text: 'Uma vez em cada computador. A tabela só aceita o seu usuário logado; a senha não é guardada (só um token de sessão renovável).' })));
    };
    draw();
    return box;
  }

  GM_registerMenuCommand('Sincronizar agora (Supabase)', () => syncNow(false));
  setTimeout(() => syncNow(true), 3000);
  setInterval(() => { if (getSb()) syncNow(true); }, 60e3);
  setInterval(() => { try { markLocalChanges(); } catch (_) {} }, 5000);

  // =====================================================================
  // 15. AVISOS DO PACS  (v1.10 — 20/11/2026)
  // O OpenBot publica os avisos do hospital no chat "Mensagem para você mesmo", começando por "PACS:".
  // Como a mensagem sai da própria conta, o WhatsApp não notifica nem marca como não lida. Este módulo
  // olha a lista de conversas e, quando aparece uma prévia nova "PACS:", mostra notificação do sistema
  // (sem som), um cartão na tela, destaca a linha e (opcional) aciona o "Marcar como não lida" do WhatsApp.
  // Só lê a lista; nunca envia. Configuração local deste computador (não sincroniza).
  // =====================================================================
  // v1.10.1: o OpenBot põe o NOME DA ROTINA na 1ª linha ("PACS LADI - avisos no WhatsApp") antes do "PACS: …";
  // na lista de conversas a prévia mostra só esse começo. Vale qualquer prévia que COMECE pela palavra PACS.
  const PACS_RE = /^\s*PACS(?![A-Za-zÀ-ÿ0-9])\s*\S/;
  const pacsLimpo = t => String(t || '').replace(/^\s*PACS LADI\s*-\s*avisos no W[^\n]*\n?/i, '').replace(/^\s*PACS:\s*/, '').trim();
  // v1.10.2: o WhatsApp costuma pôr marcas invisíveis de direção do texto antes da prévia; sem tirá-las o "começa por PACS" falha.
  const pacsNorm = t => String(t || '').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '');
  let pacsUlt = { quando: '', linhas: 0, comPacs: 0, novos: 0 };
  let pacsNL = { quando: '', res: 'nunca tentou' }; // v1.10.3: resultado da última tentativa de "marcar como não lida" (vai no diagnóstico)
  const pacsNLset = (res, extra) => { pacsNL = Object.assign({ quando: new Date().toLocaleTimeString('pt-BR'), res }, extra || {}); };
  // diagnóstico: só trechos que contêm a palavra PACS (nenhuma outra conversa entra)
  function pacsDiag() {
    const cod = t => [...String(t).slice(0, 5)].map(c => c.codePointAt(0).toString(16)).join(' ');
    const d = { versao: (typeof GM_info !== 'undefined' && GM_info.script) ? GM_info.script.version : '?', cfg: pacsCfg(), base: pacsBase,
      notif: ('Notification' in window) ? Notification.permission : 'sem', foco: document.hasFocus(), ult: pacsUlt, naoLida: pacsNL, menuFalhou: pacsMenuFalhou,
      vistos: Object.keys(pacsVistos).length, copiaDuplicada: gzDup, copiasNaPagina: gzCopias, dono: gzSouDono(), rrg: rrgUlt, linhas: [] };
    for (const row of document.querySelectorAll(ROWS)) {
      if (!/PACS/.test(row.textContent || '')) continue;
      const tit = [...row.querySelectorAll('span[title]')].map(sp => sp.getAttribute('title') || '').filter(t => /PACS/.test(t)).map(t => ({ t: t.slice(0, 50), cod: cod(t) }));
      const lin = String(row.innerText || '').split('\n').filter(l => /PACS/.test(l)).map(l => ({ t: l.slice(0, 50), cod: cod(l) }));
      const pv = pacsPrevia(row);
      d.linhas.push({ role: row.getAttribute('role'), sel: row.getAttribute('aria-selected'), tit, lin, previa: pv.slice(0, 50), hora: pacsHora(row), visto: pacsVistos[pv.slice(0, 160)] });
    }
    return d;
  }
  async function pacsCopiarDiag() {
    try { await navigator.clipboard.writeText(JSON.stringify(pacsDiag())); toast('Diagnóstico dos avisos copiado. Cole na conversa com o Claude.', 6000); }
    catch (_) { toast('Não consegui copiar. Tente de novo.', 3000); }
  }
  const pacsCfg = () => Object.assign({ on: false, naoLida: true, rrg: true, rrgNome: 'RRG' }, GM_getValue('pacs_alert', {}) || {});
  const pacsSet = o => GM_setValue('pacs_alert', Object.assign(pacsCfg(), o));
  let pacsBase = false, pacsVistos = Object.assign({}, GM_getValue('pacs_alert_seen2', {}) || {}), pacsMenuFalhou = false; // texto → hora da última vez

  function pacsPedirPermissao() {
    try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (_) {}
  }
  // prévia "PACS: ..." de uma linha da lista (texto do span com title, ou a linha de texto da própria linha)
  function pacsPrevia(row) {
    for (const sp of row.querySelectorAll('span[title]')) { const t = pacsNorm(sp.getAttribute('title')).trim(); if (PACS_RE.test(t)) return t; }
    for (const ln of pacsNorm(row.innerText || row.textContent).split('\n')) { if (PACS_RE.test(ln)) return ln.trim(); }
    return '';
  }
  function pacsHora(row) {
    const m = String(row.innerText || row.textContent || '').match(/\b\d{1,2}:\d{2}\b/);
    return m ? m[0] : '';
  }
  function pacsLembrar(t, hora) {
    delete pacsVistos[t]; pacsVistos[t] = hora; // reinsere no fim (ordem = mais recente por último)
    const ks = Object.keys(pacsVistos);
    if (ks.length > 60) ks.slice(0, ks.length - 40).forEach(k => delete pacsVistos[k]);
    GM_setValue('pacs_alert_seen2', pacsVistos);
  }
  function pacsAvisar(texto, teste, rotulo, chaveExtra) {
    const corpo = (pacsLimpo(texto) || 'Novo aviso do PACS — abra a conversa "Mensagem para você mesmo".').slice(0, 400);
    // v1.12.0: um aviso só por texto (15 min) e um só por período para o 1º paciente (OpenBot ou RRG, o que chegar antes)
    const kCheg = chaveExtra || gzChaveChegada(corpo);
    if (!teste) {
      if (kCheg && gzJaAvisou(kCheg, 12 * 3600e3)) return;
      if (!kCheg && gzJaAvisou('txt|' + gzHash(corpo), 15 * 60e3)) return;
    }
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        const n = new Notification(rotulo ? rotulo.replace(' · ', ' — ') : 'PACS — aviso', { body: corpo, silent: true, tag: 'gz-pacs-' + gzHash(kCheg || corpo) });
        n.onclick = () => { try { window.focus(); n.close(); } catch (_) {} };
      }
    } catch (_) {}
    if (!document.body) return;
    let box = document.getElementById('gz-pacs');
    if (!box) { box = el('div', { id: 'gz-pacs' }); document.body.append(box); }
    const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const c = el('div', { cls: 'gz-pacs-c', title: 'Clique para fechar' }, el('b', { text: teste ? 'PACS · TESTE' : (rotulo || 'PACS · AVISO') }), document.createTextNode(corpo), el('small', { text: hora + ' · clique para fechar' }));
    c.onclick = () => c.remove();
    box.prepend(c);
    { const cs = box.querySelectorAll('.gz-pacs-c'); for (let i = 5; i < cs.length; i++) cs[i].remove(); }
  }
  // aciona "Marcar como não lida" pelo menu de contexto da linha; se o menu não tiver a opção, fecha e não tenta mais nesta sessão
  async function pacsMarcarNaoLida(row, quieto) {
    if (pacsMenuFalhou || !row || !row.isConnected) { pacsNLset(pacsMenuFalhou ? 'desistiu: menu sem a opção nesta sessão' : 'linha sumiu da lista'); return false; }
    const alvo = row.querySelector('span[title]') || row;
    const r = alvo.getBoundingClientRect();
    alvo.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, view: GZ_VIEW, button: 2, buttons: 2, clientX: r.left + 8, clientY: r.top + r.height / 2 }));
    let item = null;
    for (let i = 0; i < 12 && !item; i++) {
      await new Promise(ok => setTimeout(ok, 80));
      item = [...document.querySelectorAll('[role="application"] li, [role="menu"] [role="menuitem"], [role="application"] [role="button"], div[role="button"][aria-label]')]
        .find(x => /marcar como n[ãa]o lida|mark as unread/i.test((x.innerText || x.textContent || '') + ' ' + (x.getAttribute('aria-label') || '')));
    }
    if (!item) {
      // rótulos do menu que abriu (textos da interface do WhatsApp, não de conversa) — para saber se o menu abriu e com que opções
      const rot = [...document.querySelectorAll('[role="application"] li, [role="menu"] [role="menuitem"], [role="menu"] li')].map(x => (x.innerText || x.textContent || '').trim().slice(0, 40)).filter(Boolean).slice(0, 15);
      pacsNLset(rot.length ? 'menu abriu sem a opção' : 'menu não abriu', { itens: rot, dialogos: document.querySelectorAll('[role="application"], [role="menu"]').length });
      if (!quieto) pacsMenuFalhou = true;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      if (!quieto) toast('Avisos do PACS: não achei "Marcar como não lida" no menu desta versão do WhatsApp. O aviso na tela continua funcionando.', 6000);
      return false;
    }
    const rotulo = (item.innerText || item.textContent || '').trim().slice(0, 40), tag = item.tagName + (item.getAttribute('role') ? '[' + item.getAttribute('role') + ']' : '');
    clickRow(item.querySelector('span, div') || item);
    await new Promise(ok => setTimeout(ok, 600));
    const menuAinda = !!document.querySelector('[role="application"] li, [role="menu"] [role="menuitem"]');
    pacsNLset('clicou na opção', { rotulo, tag, menuAindaAberto: menuAinda, linhaAindaNaLista: row.isConnected });
    return true;
  }
  // v1.12.0 (25/11/2026) — avisos duplicados: (a) se a Suíte estiver instalada DUAS vezes no Tampermonkey, só a 1ª cópia
  // que carregou na página avisa (marca no <html>); (b) o mesmo texto não vira 2 cartões/notificações em 15 min, venha de onde vier.
  const GZ_EU = Math.random().toString(36).slice(2, 10);
  let gzDup = false;
  (function gzMarcarInstancia() {
    try {
      const h = document.documentElement;
      if (!h) return;
      if (h.dataset.gzSuite && h.dataset.gzSuite !== GZ_EU) { gzDup = true; return; }
      h.dataset.gzSuite = GZ_EU;
    } catch (_) {}
  })();
  const gzSouDono = () => { try { const v = document.documentElement.dataset.gzSuite; if (!v) { document.documentElement.dataset.gzSuite = GZ_EU; return true; } return v === GZ_EU; } catch (_) { return true; } };
  let gzAvisouDup = false;
  function gzDupAviso() {
    if (gzAvisouDup) return; gzAvisouDup = true;
    try { toast('A Suíte do WhatsApp está instalada DUAS vezes no Tampermonkey. Esta cópia não vai avisar (para não duplicar). Desative a cópia antiga no painel do Tampermonkey.', 9000); } catch (_) {}
  }
  // cópias da Suíte na página = quantos <style> com o CSS do cartão de aviso existem (cada cópia injeta o seu).
  // Pega também uma cópia ANTIGA, que não conhece a marca no <html>: aí só dá para avisar o usuário.
  let gzCopias = 1;
  setTimeout(function gzContarCopias() {
    try {
      gzCopias = [...document.querySelectorAll('style')].filter(st => (st.textContent || '').includes('#gz-pacs{position:fixed')).length || 1;
      if (gzCopias > 1 && gzSouDono()) { gzAvisouDup = true; toast('A Suíte do WhatsApp está instalada ' + gzCopias + ' vezes no Tampermonkey — por isso os avisos chegam repetidos. Abra o painel do Tampermonkey e desative/apague a cópia antiga (deixe só a "WhatsApp Web - Reescrever (Gaspar)" ' + ((typeof GM_info !== 'undefined' && GM_info.script) ? GM_info.script.version : '') + ').', 15000); }
    } catch (_) {}
  }, 8000);
  const gzHash = t => { let h = 5381; const s = String(t || ''); for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
  // registro de avisos mostrados (texto → quando), na página (vale entre cópias da Suíte) e no GM (vale entre recargas)
  function gzJaAvisou(chave, janelaMs) {
    const agora = Date.now();
    try {
      const h = document.documentElement, mapa = JSON.parse(h.dataset.gzAvisos || '{}');
      for (const k of Object.keys(mapa)) if (agora - mapa[k] > 6 * 3600e3) delete mapa[k];
      if (mapa[chave] && agora - mapa[chave] < janelaMs) return true;
      mapa[chave] = agora; h.dataset.gzAvisos = JSON.stringify(mapa);
    } catch (_) {}
    const g = Object.assign({}, GM_getValue('gz_avisos', {}) || {});
    for (const k of Object.keys(g)) if (agora - g[k] > 6 * 3600e3) delete g[k];
    if (g[chave] && agora - g[chave] < janelaMs) return true;
    g[chave] = agora; GM_setValue('gz_avisos', g);
    return false;
  }
  // 1º paciente: o mesmo aviso pode vir pelo OpenBot ("PACS: 🩺 1º paciente US (manhã) …") e pelo RRG ("🩺 1º paciente de US (manhã) …").
  // A chave é dia + período: o 1º que chegar avisa, o outro é ignorado.
  function gzChaveChegada(t) {
    const m = pacsNorm(t).match(/1\s*[ºo°]\s*paciente[^()\n]*\((manh[ãa]|tarde)\)/i);
    if (!m) return '';
    return 'cheg|' + new Date().toLocaleDateString('sv-SE') + '|' + (/tarde/i.test(m[1]) ? 'tarde' : 'manha');
  }
  // contato do bot (RRG): só a prévia que fala do 1º paciente; o resto das conversas com o bot não vira aviso
  const rrgVistos = Object.assign({}, GM_getValue('rrg_seen', {}) || {});
  let rrgBase = false, rrgUlt = { quando: '', achou: false, hora: '', ehChegada: false };
  function rrgVarrer() {
    const c = pacsCfg();
    if (!c.on || !c.rrg) return;
    const alvo = grpChave(c.rrgNome || 'RRG');
    const row = [...document.querySelectorAll(ROWS)].find(r => !r.closest('#gz-pinsec') && r.querySelector('span[title]') && grpChave(r.querySelector('span[title]').getAttribute('title')) === alvo);
    rrgUlt = { quando: new Date().toLocaleTimeString('pt-BR'), achou: !!row, hora: '', ehChegada: false };
    if (!row) return;
    const info = grpLer(row);
    const texto = [info.texto, ...info.tits.slice(1), info.previa].join(' \n ');
    const chave = gzChaveChegada(texto);
    rrgUlt.hora = info.hora; rrgUlt.ehChegada = !!chave;
    if (!chave || !/^\d{1,2}:\d{2}$/.test(info.hora)) return;
    const sig = chave + '|' + info.hora;
    if (rrgVistos[sig]) return;
    rrgVistos[sig] = Date.now();
    const ks = Object.keys(rrgVistos); if (ks.length > 40) ks.slice(0, ks.length - 30).forEach(k => delete rrgVistos[k]);
    GM_setValue('rrg_seen', rrgVistos);
    if (!rrgBase) return; // 1ª varredura: só registra o que já estava na lista
    const corpo = (info.tits[1] || info.texto || info.previa || '').replace(/\s*\n\s*/g, '\n').trim();
    pacsAvisar(corpo || '🩺 1º paciente chegou — abra a conversa com o bot.', false, 'RRG · 1º PACIENTE', chave);
    row.classList.add('gz-pacs-row'); // a mensagem vem de outro número: o WhatsApp já deixa como não lida e notifica o celular
  }
  setInterval(() => { try { if (gzDup || !gzSouDono()) { if (gzDup) gzDupAviso(); return; } rrgVarrer(); rrgBase = true; } catch (_) {} }, 3000);

  function pacsVarrer() {
    if (!pacsCfg().on) return;
    if (gzDup || !gzSouDono()) { if (gzDup) gzDupAviso(); return; }
    const rows = [...document.querySelectorAll(ROWS)];
    if (!rows.length) return;
    const novos = []; let comPacs = 0;
    for (const row of rows) {
      const t = pacsPrevia(row);
      if (!t) { row.classList.remove('gz-pacs-row'); continue; }
      comPacs++;
      // novo = texto nunca visto, ou o mesmo texto com OUTRA hora (HH:MM). Quando a hora vira "Ontem" não é aviso novo.
      const tk = t.slice(0, 160), hora = pacsHora(row), antes = pacsVistos[tk];
      if (antes !== undefined && (!hora || hora === antes)) continue;
      pacsLembrar(tk, hora);
      if (pacsBase) novos.push({ row, t });
    }
    // 1ª varredura depois de abrir: só registra o que já estava na lista (não avisa mensagem antiga)
    pacsUlt = { quando: new Date().toLocaleTimeString('pt-BR'), linhas: rows.length, comPacs, novos: novos.length };
    if (!pacsBase) { pacsBase = true; return; }
    for (const n of novos) {
      n.row.classList.add('gz-pacs-row');
      pacsAvisar(n.t, false);
      const aberta = n.row.getAttribute('aria-selected') === 'true' || !!n.row.querySelector('[aria-selected="true"]');
      if (!pacsCfg().naoLida) pacsNLset('opção desligada');
      else if (aberta && document.hasFocus()) pacsNLset('pulou: a conversa estava aberta e a janela em foco');
      else pacsMarcarNaoLida(n.row).catch(e => pacsNLset('erro: ' + String(e && e.message).slice(0, 80)));
    }
  }
  setInterval(() => { try { pacsVarrer(); } catch (_) {} }, 3000);
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow.__GZ_TEST__) unsafeWindow.__GZ_TEST__.pacs = { pacsVarrer, pacsPrevia, pacsAvisar, pacsMarcarNaoLida, pacsCfg, pacsSet, pacsDiag, base: () => pacsBase };

  // =====================================================================
  // 16. GRUPOS VIGIADOS  (v1.11 — 20/11/2026)
  // Dois grupos do serviço, escolhidos nos Ajustes (os nomes ficam só neste navegador):
  //   • "foto": toda FOTO enviada por outra pessoa = pedido de exame para laudo;
  //   • "palavras": só mensagens com as palavras-chave (ultrassom/Doppler) ou que marcam o usuário.
  // Cada achado entra numa LISTA DE PENDENTES que fica na tela até o clique em "Ciente" — não depende da
  // bolinha de não lida do WhatsApp (que some ao abrir o grupo ou ler no celular).
  // Só lê a lista de conversas. NUNCA envia, responde ou reage. Não usa IA nem serviço externo.
  // =====================================================================
  const GRP_KW_PADRAO = 'usg, ultras, doppler, dopler, transvaginal, endovaginal';
  const grpCfg = () => Object.assign({ on: false, fotoNome: '', palNome: '', palavras: GRP_KW_PADRAO, mencao: true, horario: true, naoLida: true }, GM_getValue('grp_watch', {}) || {});
  const grpSet = o => GM_setValue('grp_watch', Object.assign(grpCfg(), o));
  const grpChave = t => pacsNorm(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  let grpPend = (GM_getValue('grp_pend', []) || []).slice(-60);
  let grpSig = Object.assign({}, GM_getValue('grp_sig', {}) || {});   // grupo → assinatura da última mensagem vista
  let grpJa = (GM_getValue('grp_ja', []) || []).slice(-80);            // assinaturas que já viraram pendente (não repete)
  const grpVisto = {};                                                 // grupo → última vez em que a linha estava na lista
  const grpIni = Date.now();
  const GRP_IGNORA = /\b(digitando|gravando|typing|recording)\b|\breagiu com\b|\breacted\b/i; // estados passageiros e reações não são mensagem nova

  function grpAlvos(c) {
    const a = [];
    if ((c.fotoNome || '').trim()) a.push({ id: 'foto', modo: 'foto', nome: c.fotoNome.trim(), chave: grpChave(c.fotoNome) });
    if ((c.palNome || '').trim()) a.push({ id: 'pal', modo: 'palavras', nome: c.palNome.trim(), chave: grpChave(c.palNome) });
    return a;
  }
  // lê uma linha da lista de conversas sem abrir a conversa
  // v1.11.1 (diagnóstico real de 20/11): as linhas NÃO têm data-icon. Estrutura do texto, em linhas:
  //   nome · hora · remetente · ":" · mensagem · [contador] · [etiqueta]. Mensagem própria ou de sistema não tem a linha ":".
  // Mídia = há um ícone (svg) entre o nome e o texto da mensagem, fora dos selos com aria-label (fixada, silenciada, não lidas).
  const GRP_NAO_PEDIDO = /^(\d{1,2}:\d{2}|figurinha|sticker|gif|[áa]udio|mensagem de voz|mensagem apagada|esta mensagem foi apagada)$/i;
  function grpLer(row) {
    const spans = [...row.querySelectorAll('span[title]')];
    const tits = spans.map(sp => pacsNorm(sp.getAttribute('title')).trim());
    const nomeEl = spans[0] || null, msgEl = spans[1] || null;
    const nome = tits[0] || '';
    const linhas = pacsNorm(row.innerText || row.textContent).split('\n').map(x => x.trim()).filter(Boolean);
    const icones = [...row.querySelectorAll('[data-icon]')].map(x => x.getAttribute('data-icon') || '');
    const arias = [...row.querySelectorAll('[aria-label]')].map(x => (x.getAttribute('aria-label') || '').trim());
    const hora = linhas.find(l => /^\d{1,2}:\d{2}$/.test(l)) || '';   // só a hora que está sozinha na linha (não um horário escrito na mensagem)
    const resto = linhas.filter(l => l !== nome && l !== hora && !/^\d{1,3}$/.test(l));
    const previa = resto.join(' ').replace(/\s+/g, ' ').trim();
    const tudo = [...tits.slice(1), previa].join(' \n ');
    // remetente: a linha antes do ":" (ou uma linha curta terminada em ":")
    let quem = '', texto = '';
    const iSep = linhas.findIndex((l, k) => k > 0 && (l === ':' || (/:$/.test(l) && l.length <= 42 && l !== nome)));
    if (iSep > 0) {
      quem = (linhas[iSep] === ':' ? linhas[iSep - 1] : linhas[iSep].replace(/:$/, '')).replace(/^~\s*/, '').trim();
      texto = linhas[iSep + 1] || '';
    }
    if (tits[1]) texto = tits[1].replace(/\s*\n\s*/g, ' · ');
    // v1.11.2 (estrutura real, 20/11): o texto da última mensagem fica em span[data-testid="last-msg-status"] (o title é a mensagem
    // inteira) e o ícone de mídia em [data-testid="chat-msg-symbol"] > svg > title ("ic-image" = foto). Selos ficam em outra célula.
    const st = row.querySelector('[data-testid="last-msg-status"]') || msgEl;
    const simbolos = st ? [...st.querySelectorAll('svg')].filter(v => !(v.closest('[aria-label]') && st.contains(v.closest('[aria-label]'))))
      .map(v => ((v.querySelector('title') || {}).textContent || '?').trim().slice(0, 30)) : [];
    const midia = simbolos.length > 0;
    const ehFoto = simbolos.some(n => /image|photo|camera|album/i.test(n));
    const naoEhPedido = simbolos.some(n => /mic|audio|ptt|voice|sticker|gif|block|delete|revoke|done|check|schedule|clock|time|poll|location|contact|person|call/i.test(n));
    const semPedido = GRP_NAO_PEDIDO.test(texto.trim());
    return {
      nome, hora, previa, tudo, icones, arias, linhas, tits, quem, texto: texto.trim(), midia, simbolos,
      meu: !quem,                                                                                   // sem remetente = mensagem minha ou de sistema
      foto: !!quem && (ehFoto || (!semPedido && !naoEhPedido && (midia || /📷/.test(previa) || resto.some(l => /^(foto|imagem|photo)$/i.test(l))))),   // foto pelo nome do ícone; outra mídia desconhecida (documento, vídeo) também conta
      marca: icones.some(x => /mention/i.test(x)) || arias.some(a => /men[çc]|mention/i.test(a)) || !!row.querySelector('[data-testid*="mention"]'),
      naoLida: arias.some(a => /n[ãa]o lida|unread/i.test(a)) || linhas.some(l => /^\d{1,3}$/.test(l)),
    };
  }
  // estrutura da linha SEM conteúdo (para diagnóstico): etiquetas, nomes de atributos, tamanhos de texto e identificação de ícones
  function grpEsq(node, lim = { n: 1700 }) {
    if (lim.n <= 0) return '';
    if (node.nodeType === 3) { const t = node.textContent.trim(); if (!t) return ''; lim.n -= 4; return '#' + t.length; }
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toLowerCase(), a = [];
    for (const at of node.attributes) {
      const k = at.name, v = at.value;
      if (/^(class|style|src|href|tabindex|draggable|translate|id)$/.test(k)) continue;
      if (/^(role|dir|aria-hidden|data-icon|data-testid|viewbox|aria-selected|aria-colindex)$/i.test(k)) a.push(k + '=' + v.slice(0, 30));
      else if (k === 'aria-label') a.push('aria=' + (/lida|unread|men[çc]|mention|fixad|pinned|silenc|mute/i.test(v) && v.length < 40 ? v : v.length));
      else if (k === 'title' || k === 'alt') a.push(k + ':' + v.length);
      else a.push(k);
    }
    let dentro = '';
    if (tag === 'svg') { const t = node.querySelector('title'), d = node.querySelector('path'); dentro = (t ? 'T=' + t.textContent.slice(0, 30) : '') + (d ? ' d=' + (d.getAttribute('d') || '').slice(0, 14) : ''); }
    else dentro = [...node.childNodes].map(c => grpEsq(c, lim)).filter(Boolean).join(' ');
    const s = '<' + tag + (a.length ? ' ' + a.join(' ') : '') + '>' + dentro + '</>';
    lim.n -= tag.length + a.join(' ').length + 6;
    return s;
  }
  function grpPalavras(c) { return String(c.palavras || '').split(',').map(grpChave).filter(k => k.length >= 2); }
  // devolve o motivo do aviso, ou '' quando a mensagem não interessa
  function grpAvaliar(g, info, c) {
    if (info.meu || GRP_IGNORA.test(info.previa)) return '';
    if (g.modo === 'foto') return info.foto ? 'Pedido para laudo' : '';
    const base = ' ' + grpChave(info.tudo) + ' ';
    const achou = grpPalavras(c).find(k => new RegExp('(^|[^a-z0-9])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(base));
    if (achou) return 'Ultrassom / Doppler';
    if (c.mencao && info.marca && /@\S/.test(info.tudo)) return 'Você foi marcado';
    return '';
  }
  const grpNoHorario = (d = new Date()) => d.getDay() >= 1 && d.getDay() <= 5 && d.getHours() >= 7 && d.getHours() < 18;
  function grpSalvar() { GM_setValue('grp_pend', grpPend); }
  function grpCiente(id) { grpPend = id === '*' ? [] : grpPend.filter(p => p.id !== id); grpSalvar(); grpRender(); }
  function grpAbrir(chave) {
    const row = chave && [...document.querySelectorAll(ROWS)].find(r => !r.closest('#gz-pinsec') && r.querySelector('span[title]') && grpChave(r.querySelector('span[title]').getAttribute('title')) === chave);
    if (row) clickRow(row.querySelector('span[title]') || row); else toast('Não achei o grupo na parte visível da lista. Role a lista de conversas até ele.', 4500);
  }
  function grpRender() {
    if (!document.body) return;
    let p = document.getElementById('gz-pend');
    const c = grpCfg();
    if (!c.on || !grpPend.length) { if (p) p.remove(); return; }
    let box = document.getElementById('gz-pacs');
    if (!box) { box = el('div', { id: 'gz-pacs' }); document.body.append(box); }
    if (p) p.remove();
    const min = !!GM_getValue('grp_pend_min', false);
    const fora = grpAlvos(c).filter(g => Date.now() - (grpVisto[g.id] || grpIni) > 90000).map(g => g.nome);
    p = el('div', { id: 'gz-pend' },
      el('div', { cls: 'gz-pend-h' },
        el('b', { text: '📋 Pendentes do WhatsApp (' + grpPend.length + ')' }),
        el('span', { cls: 'gz-sp' }),
        min ? null : el('button', { cls: 'gz-pend-b', text: 'Ciente em todos', onclick: () => grpCiente('*') }),
        el('button', { cls: 'gz-pend-b', text: min ? 'Mostrar' : 'Recolher', onclick: () => { GM_setValue('grp_pend_min', !min); grpRender(); } })),
      min ? null : grpPend.slice().reverse().map(it => el('div', { cls: 'gz-pend-i' },
        el('b', { text: it.rot + ' · ' + it.dia + ' ' + it.hora }),
        el('div', { cls: 'gz-pend-t', text: (it.quem ? it.quem + ': ' : '') + (it.txt || '(sem texto)') }),
        el('div', { cls: 'gz-pend-a' },
          el('small', { text: it.grupo }),
          el('span', { cls: 'gz-sp' }),
          el('button', { cls: 'gz-pend-b', text: 'Abrir', onclick: () => grpAbrir(it.chave) }),
          el('button', { cls: 'gz-pend-b pri', text: 'Ciente', onclick: () => grpCiente(it.id) })))),
      (!min && fora.length) ? el('div', { cls: 'gz-pend-w', text: '⚠ Fora da parte visível da lista (não estou vendo): ' + fora.join(' · ') + '. Role a lista de conversas até o topo.' }) : null);
    box.append(p);
  }
  function grpNovo(g, info, motivo, row, c, teste) {
    const d = new Date();
    // v1.12.0: a mesma mensagem do mesmo grupo não vira 2 pendentes/notificações (2 cópias da Suíte, ou a linha relida)
    if (!teste && gzJaAvisou('grp|' + g.id + '|' + (info.hora || '') + '|' + gzHash(grpChave(info.texto || info.previa || '')), 30 * 60e3)) return;
    grpPend.push({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 6), g: g.id, chave: g.chave, grupo: g.nome, rot: motivo,
      hora: info.hora || d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), dia: d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
      quem: String(info.quem || '').slice(0, 40), txt: String(info.texto || '').slice(0, 220), ts: Date.now() });
    grpPend = grpPend.slice(-60); grpSalvar(); grpRender();
    if (row) row.classList.add('gz-pacs-row');
    // notificação do sistema SEM som e sem o conteúdo da mensagem (só o tipo, o grupo e a hora); fora do horário entra só na lista
    if (teste || !c.horario || grpNoHorario(d)) {
      try {
        if ('Notification' in window && Notification.permission === 'granted') {
          const n = new Notification('WhatsApp — ' + motivo, { body: g.nome + ' · ' + (info.hora || ''), silent: true, tag: 'gz-grp-' + gzHash(g.id + '|' + (info.hora || '') + '|' + (info.texto || '')) });
          n.onclick = () => { try { window.focus(); n.close(); } catch (_) {} };
        }
      } catch (_) {}
    }
    // reforço: se o WhatsApp já deu a mensagem como lida (grupo aberto), marca de novo como não lida — menos quando se está digitando
    if (row && c.naoLida && !teste) setTimeout(() => {
      try {
        if (!row.isConnected || grpLer(row).naoLida) return;
        const ae = document.activeElement;
        if (ae && ae.isContentEditable && document.hasFocus()) return;
        pacsMarcarNaoLida(row, true).catch(() => {});
      } catch (_) {}
    }, 2500);
  }
  function grpVarrer() {
    const c = grpCfg();
    if (!c.on) return;
    if (gzDup || !gzSouDono()) { if (gzDup) gzDupAviso(); return; }
    const alvos = grpAlvos(c);
    if (!alvos.length) return;
    const feito = {};
    for (const row of document.querySelectorAll(ROWS)) {
      if (row.closest('#gz-pinsec')) continue;
      const sp = row.querySelector('span[title]');
      if (!sp) continue;
      const g = alvos.find(a => a.chave === grpChave(sp.getAttribute('title')));
      if (!g || feito[g.id]) continue;
      feito[g.id] = 1; grpVisto[g.id] = Date.now();
      const info = grpLer(row);
      if (!/^\d{1,2}:\d{2}$/.test(info.hora) || GRP_IGNORA.test(info.previa)) continue;   // "Ontem", digitando, reação: não é mensagem nova
      const sig = g.id + '|' + info.hora + '|' + grpChave(info.tudo).slice(0, 200) + (info.foto ? '|f' : '');
      const antes = grpSig[g.id];
      if (antes === sig) continue;
      grpSig[g.id] = sig; GM_setValue('grp_sig', grpSig);
      if (antes === undefined || grpJa.includes(sig)) continue;                        // 1ª vez que vê o grupo: só registra
      const motivo = grpAvaliar(g, info, c);
      if (!motivo) continue;
      grpJa.push(sig); grpJa = grpJa.slice(-80); GM_setValue('grp_ja', grpJa);
      grpNovo(g, info, motivo, row, c, false);
    }
  }
  // diagnóstico SEM conteúdo: nenhum nome de pessoa e nenhum texto de mensagem — só estrutura, ícones e o que foi decidido
  function grpDiag() {
    const c = grpCfg(), alvos = grpAlvos(c);
    const ok = /lida|unread|men[çc]|mention|foto|photo|imag|fixad|pinned|silenc|mute|entregue|enviad|pendente|deliver|sent|read/i;
    const d = { versao: (typeof GM_info !== 'undefined' && GM_info.script) ? GM_info.script.version : '?',
      cfg: { on: c.on, temGrupoFoto: !!alvos.find(a => a.id === 'foto'), temGrupoPalavras: !!alvos.find(a => a.id === 'pal'), palavras: grpPalavras(c), mencao: c.mencao, horario: c.horario, naoLida: c.naoLida },
      noHorario: grpNoHorario(), notif: ('Notification' in window) ? Notification.permission : 'sem', pendentes: grpPend.length,
      linhasNaLista: document.querySelectorAll(ROWS).length, grupos: [] };
    for (const g of alvos) {
      const row = [...document.querySelectorAll(ROWS)].find(r => !r.closest('#gz-pinsec') && r.querySelector('span[title]') && grpChave(r.querySelector('span[title]').getAttribute('title')) === g.chave);
      if (!row) { d.grupos.push({ id: g.id, achouNaLista: false }); continue; }
      const i = grpLer(row);
      d.grupos.push({ id: g.id, achouNaLista: true, role: row.getAttribute('role'), hora: i.hora, titulos: i.tits.map(t => t.length), linhas: i.linhas.map(l => l.length),
        previaTam: i.previa.length, temRemetente: !!i.quem, icones: i.icones, arias: i.arias.map(a => ok.test(a) && a.length < 40 ? a : '(outro:' + a.length + ')'),
        meu: i.meu, midia: i.midia, simbolos: i.simbolos, foto: i.foto, marca: i.marca, temArroba: /@\S/.test(i.tudo), naoLida: i.naoLida, ignorada: GRP_IGNORA.test(i.previa), avisaria: grpAvaliar(g, i, c) || '(não)', esqueleto: grpEsq(row) });
    }
    return d;
  }
  async function grpCopiarDiag() {
    try { await navigator.clipboard.writeText(JSON.stringify(grpDiag())); toast('Diagnóstico dos grupos copiado (sem nomes nem mensagens). Cole na conversa com o Claude.', 6000); }
    catch (_) { toast('Não consegui copiar. Tente de novo.', 3000); }
  }
  function grpTestar() {
    const c = grpCfg();
    if (!c.on) { toast('Ligue antes a opção "Vigiar os grupos".', 3500); return; }
    pacsPedirPermissao();
    grpNovo({ id: 'teste', chave: '', nome: 'Teste da Suíte' }, { hora: '', quem: '', texto: '🧪 Exemplo de pendente — clique em "Ciente" para tirar da lista.' }, 'Teste', null, c, true);
  }
  setInterval(() => { try { grpVarrer(); } catch (_) {} }, 1500);
  setTimeout(() => { try { grpRender(); } catch (_) {} }, 4000);
  setInterval(() => { try { if (document.getElementById('gz-pend')) grpRender(); } catch (_) {} }, 60000);
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow.__GZ_TEST__) unsafeWindow.__GZ_TEST__.grp = { grpVarrer, grpLer, grpAvaliar, grpCfg, grpSet, grpDiag, grpEsq, grpCiente, grpRender, grpNoHorario, pend: () => grpPend };

  // =====================================================================
  // 17. PRIVACIDADE — O QUE OS OUTROS VEEM  (v1.16 — 23/12/2026)
  // Intercepta, dentro da própria página, as funções com que o WhatsApp Web avisa "online", "digitando…",
  // "gravando áudio…", "lido" e "status visto". Nada é enviado a mais: o aviso apenas deixa de sair.
  // Regras de segurança do módulo:
  //  • a função trocada consulta a opção a cada chamada; desligada (ou com qualquer erro) = comportamento original;
  //  • só age depois do login (lista de conversas na tela), para não acordar módulos do WhatsApp antes da hora;
  //  • nunca força Stream.available: o "lido" depende dele, e as conversas deixariam de ser marcadas como lidas;
  //  • se uma função não existir na versão do WhatsApp, o painel mostra ⚠️ e o resto continua normal.
  // =====================================================================
  const SIN_W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const SIN_TXT = {
    online: 'Ficar invisível (não aparecer "online")',
    digitando: 'Não mostrar "digitando…"',
    gravando: 'Não mostrar "gravando áudio…"',
    leitura: 'Não confirmar leitura ao abrir a conversa (ela segue não lida até você responder ou usar "Marcar como lida")',
    status: 'Ver status sem aparecer para quem publicou',
  };
  const sinOk = { online: false, digitando: false, gravando: false, leitura: false, status: false };
  const sinN = { online: 0, digitando: 0, gravando: 0, leitura: 0, status: 0 };
  const sinUlt = {}, sinResp = new Map(); // sinResp: conversa → hora da última resposta enviada daqui
  let sinInicio = 0, sinOnlineAntes = null;

  function sinConta(k) { const t = Date.now(); if (t - (sinUlt[k] || 0) > 4000) sinN[k]++; sinUlt[k] = t; }
  function sinMod(nome) { try { return (typeof SIN_W.require === 'function' && SIN_W.require(nome)) || null; } catch (_) { return null; } }
  // troca m[fn] por fabrica(original); true = a troca está valendo agora
  function sinTrocar(nome, fn, fabrica) {
    const m = sinMod(nome);
    if (!m || typeof m[fn] !== 'function') return false;
    if (m[fn].__gzPriv) return true;
    const nova = fabrica(m[fn]);
    nova.__gzPriv = true;
    try { m[fn] = nova; } catch (_) {}
    if (m[fn] !== nova) { try { Object.defineProperty(m, fn, { configurable: true, writable: true, enumerable: true, value: nova }); } catch (_) {} }
    return m[fn] === nova;
  }
  // barra a chamada quando a opção k está ligada e o teste passa; em qualquer erro, segue o original
  const sinBarrar = (k, teste, retorno) => orig => function () {
    let barrar = false;
    try { barrar = !!pSinais[k] && (!teste || !!teste.apply(null, arguments)); if (barrar) sinConta(k); } catch (_) { barrar = false; }
    return barrar ? retorno() : orig.apply(this, arguments);
  };
  const SIN_NADA = () => undefined, SIN_PROM = () => (SIN_W.Promise || Promise).resolve();

  function sinPresenca(visivel) {
    const m = sinMod('WAWebPresenceChatAction');
    if (!m) return;
    try {
      if (!visivel) return m.sendPresenceUnavailable && m.sendPresenceUnavailable();
      const st = sinMod('WAWebStreamModel');
      if (st && st.Stream && st.Stream.available && m.sendPresenceAvailable) m.sendPresenceAvailable();
    } catch (_) {}
  }

  function sinaisAplicar() {
    if (gzDup || !gzSouDono()) return;
    if (!document.getElementById('pane-side')) return;
    if (!sinInicio) sinInicio = Date.now();
    const PC = 'WAWebPresenceChatAction', UN = 'WAWebUpdateUnreadChatAction';
    // cada sinal tem a barreira principal (tela) e, quando existe, uma segunda no envio
    const on1 = sinTrocar(PC, 'sendPresenceAvailable', sinBarrar('online', null, SIN_NADA));
    const on2 = sinTrocar('WASendPresenceStatusProtocol', 'sendPresenceStatusProtocol', sinBarrar('online', e => e && e.status === 'available', SIN_PROM));
    const di1 = sinTrocar(PC, 'markComposing', sinBarrar('digitando', null, SIN_NADA));
    const gr1 = sinTrocar(PC, 'markRecording', sinBarrar('gravando', null, SIN_NADA));
    const cs2 = sinTrocar('WASendChatStateProtocol', 'sendChatStateProtocol', orig => function (para, tipo) {
      const k = tipo === 'typing' ? 'digitando' : tipo === 'recording_audio' ? 'gravando' : '';
      if (k && pSinais[k]) { sinConta(k); return SIN_PROM(); }
      return orig.apply(this, arguments);
    });
    // leitura: barra o "lido" automático; responder pela própria conversa libera, e "Marcar como lida" usa outro caminho (não passa aqui)
    const semResposta = e => {
      const c = e && e.chat;
      if (!c) return true;
      for (const id of [c.id, c.accountLid]) {
        const s = id ? String(id) : '';
        if (s && Date.now() - (sinResp.get(s) || 0) < 30000) { sinResp.delete(s); return false; }
      }
      return true;
    };
    sinTrocar('WAWebSendMsgRecordAction', 'sendMsgRecord', orig => function (msg) {
      try { const r = msg && msg.type !== 'protocol' && msg.id && msg.id.remote; if (r) { sinResp.set(String(r), Date.now()); if (sinResp.size > 50) sinResp.delete(sinResp.keys().next().value); } } catch (_) {}
      return orig.apply(this, arguments);
    });
    const le1 = sinTrocar(UN, 'sendSeen', sinBarrar('leitura', semResposta, SIN_PROM));
    const mUn = sinMod(UN);
    const le2 = !(mUn && typeof mUn.sendSeenDebounced === 'function') || sinTrocar(UN, 'sendSeenDebounced', sinBarrar('leitura', semResposta, SIN_PROM));
    const st1 = sinTrocar('WAWebSendReadReceiptJob', 'markStatusRead', orig => function (msg, t, op) {
      if (!pSinais.status) return orig.apply(this, arguments);
      sinConta('status');
      return orig.call(this, msg, t, Object.assign({}, op || {}, { sendReceipt: false })); // marca como visto só do seu lado
    });
    // com o "backend separado" do WhatsApp ligado, o status visto sai por outro caminho: melhor avisar que não vale do que fingir
    let separado = false; try { const b = sinMod('WAWebBackendRuntime'); separado = !!(b && b.isWebDiBackendEnabled && b.isWebDiBackendEnabled()); } catch (_) {}
    const primeiraOnline = !sinOk.online && (on1 || on2);
    Object.assign(sinOk, { online: on1 || on2, digitando: di1 || cs2, gravando: gr1 || cs2, leitura: le1 && le2, status: st1 && !separado });
    if (primeiraOnline) { sinOnlineAntes = pSinais.online; if (pSinais.online) sinPresenca(false); } // pode ter saído um "online" enquanto a página abria
  }

  // a opção mudou aqui, em outra aba ou em outro computador
  function sinaisMudaram() {
    pSinais = lerSinais();
    if (sinOnlineAntes !== null && sinOnlineAntes !== pSinais.online) sinPresenca(!pSinais.online);
    if (sinOk.online) sinOnlineAntes = pSinais.online;
  }
  function setSinal(k, v) { GM_setValue('priv_sinais', Object.assign({}, lerSinais(), { [k]: !!v })); sinaisMudaram(); }

  function sinEstado(k) {
    if (!pSinais[k]) return 'desligada';
    if (sinOk[k]) return '✅ ativa' + (sinN[k] ? ` · segurou ${sinN[k]}× desde que a página abriu` : '');
    if (!sinInicio || Date.now() - sinInicio < 30000) return '⏳ esperando o WhatsApp carregar';
    return '⚠️ não encontrada nesta versão do WhatsApp — este aviso está saindo normalmente';
  }
  function sinaisBox() {
    const box = el('div', {});
    const linhas = Object.keys(SIN_TXT).map(k => {
      const st = el('div', { cls: 'gz-note', style: 'margin:0 0 5px 24px', text: sinEstado(k) });
      box.append(chkInline(SIN_TXT[k], () => pSinais[k], v => { setSinal(k, v); st.textContent = sinEstado(k); }), st);
      return [k, st];
    });
    const t = setInterval(() => { if (!box.isConnected) return clearInterval(t); for (const [k, st] of linhas) st.textContent = sinEstado(k); }, 1500);
    box.append(el('div', { cls: 'gz-note', text: 'Vale no WhatsApp Web dos computadores com este script. No celular você continua aparecendo como sempre. Invisível, talvez você também deixe de ver o "online" dos outros neste computador. Tocar um áudio continua avisando que ele foi ouvido.' }));
    return box;
  }

  // só estrutura e contagens: nenhum nome, número ou texto de conversa
  function sinaisDiag() {
    const n = s => { try { return document.querySelectorAll(s).length; } catch (_) { return -1; } };
    let backend = null; try { const b = sinMod('WAWebBackendRuntime'); backend = b && b.isWebDiBackendEnabled ? !!b.isWebDiBackendEnabled() : null; } catch (_) {}
    return { versao: (typeof GM_info !== 'undefined' && GM_info.script) ? GM_info.script.version : '?', wa: (SIN_W.Debug && SIN_W.Debug.VERSION) || null,
      apagadas: delOk, linhas: linhaInfo, larguraTela: innerWidth, sinais: pSinais, ativos: Object.assign({}, sinOk), segurou: Object.assign({}, sinN), backendSeparado: backend, tela: pTela,
      naTela: { linhas: n('#pane-side [role="row"], #pane-side [role="listitem"]'), titulos: n('#pane-side [data-testid="cell-frame-title"]'), previas: n('#pane-side [data-testid="cell-frame-secondary"]'),
        fotos: n('#pane-side img'), mensagens: n('#main [data-id]'), autores: n('#main [data-testid="author"]'), campo: n('#main footer [contenteditable="true"]'),
        audios: n(`#main [data-id]:has(${SEL_AUDIO})`), status: n('.statusList [role="listitem"]'), statusAberto: n('[data-animate-status-viewer]') } };
  }
  async function sinaisCopiarDiag() {
    try { await navigator.clipboard.writeText(JSON.stringify(sinaisDiag())); toast('Diagnóstico copiado (só contagens, sem nomes nem mensagens). Cole na conversa com o Claude.', 6000); }
    catch (_) { toast('Não consegui copiar. Tente de novo.', 3000); }
  }

  let sinTick = 0;
  setInterval(() => {
    sinTick++;
    const tudo = Object.values(sinOk).every(Boolean);
    if ((tudo || (sinInicio && Date.now() - sinInicio > 120000)) && sinTick % 10) return; // depois de tudo no lugar, só confere a cada 10 s
    safe('sinais', sinaisAplicar);
  }, 1000);
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow.__GZ_TEST__) unsafeWindow.__GZ_TEST__.priv = { sinaisAplicar, sinaisDiag, sinEstado, setSinal, setTela, toggleTela, cssPriv, lerSinais, lerTela, ok: sinOk, n: sinN };

  // =====================================================================
  // 18. MENSAGENS APAGADAS, NA ORIGEM  (v1.18 — 23/12/2026)
  // Toda exclusão que chega (conversa aberta, fechada, silenciada ou arquivada) passa por
  // WAWebDBProcessRevokeMsgs.processRevokeMsgs*, ANTES de o WhatsApp remover o texto do banco do navegador.
  // Aqui só se lê a mensagem indicada na ordem e se guarda ela. Nenhuma conversa é copiada. A exclusão segue normal.
  //  • não lê histórico, não toca nas mensagens que você mesmo enviou, nem em status, canais e visualização única;
  //  • a ordem espera no máximo 2,5 s pela leitura; com erro, segue o original;
  //  • depende de o WhatsApp Web estar aberto quando a ordem chega.
  // =====================================================================
  const DEL_FN = ['processRevokeMsgsAndGetCleanupEligibleKeys', 'processRevokeMsgs', 'processRevokeMsgsWithOutcome'];
  const delOk = { ligado: false, vistas: 0, guardadas: 0, semTexto: 0, erros: 0, ultimoErro: '' };
  const delMidia = new Set(['image', 'video', 'audio', 'ptt', 'document', 'sticker', 'ptv']);
  function delEstado() {
    if (ui.antiDelete === false) return 'Desligado.';
    return delOk.ligado ? `✅ Vigiando neste computador · ${delOk.guardadas} recuperada(s) desde que a página abriu` : '⏳ Ainda não ativo neste computador (ou não encontrado nesta versão do WhatsApp).';
  }
  function delChave(k) { return (k && typeof k === 'object' && typeof k.id === 'string' && k.id) || String(k || '').split('_')[2] || ''; }
  async function delLer(ordens) {
    const alvo = ordens.filter(o => o && o.revokeMsgKey && !o.revokeMsgKey.fromMe && !/@(broadcast|newsletter)/.test(String(o.revokeMsgKey.remote || o.revokeMsgKey)));
    if (!alvo.length) return [];
    delOk.vistas += alvo.length;
    const alt = sinMod('WAWebLidMigrationUtils'), ser = sinMod('WAWebDBMessageSerialization');
    const pares = alvo.map(o => { const ks = [String(o.revokeMsgKey)]; try { const a = alt && alt.getAlternateMsgKey(o.revokeMsgKey); if (a) ks.push(String(a)); } catch (_) {} return ks; });
    const linhas = await sinMod('WAWebSchemaMessage').getMessageTable().bulkGet(pares.flat()); // sem o 2º parâmetro = já decifrado
    const porId = new Map(linhas.filter(Boolean).map(l => [String(l.id), l])), out = [];
    alvo.forEach((o, i) => {
      const l = pares[i].map(k => porId.get(k)).find(Boolean);
      if (!l || l.type === 'revoked' || l.type === 'ciphertext' || l.isViewOnce) return;
      let m = l; try { if (ser) m = ser.messageFromDbRow(l) || l; } catch (_) {}
      out.push({ o, m });
    });
    return out;
  }
  function delMontar({ o, m }) {
    const nome = f => { try { return f() || null; } catch (_) { return null; } };
    const rem = o.revokeMsgKey.remote, chat = nome(() => sinMod('WAWebChatCollection').ChatCollection.get(rem));
    const midia = delMidia.has(m.type);
    const texto = midia ? m.caption : m.type === 'poll_creation' ? m.pollName : m.type === 'location' ? [m.title || m.loc, m.lat != null ? `${m.lat}, ${m.lng}` : ''].filter(Boolean).join(' · ') : m.type === 'vcard' ? m.vcardFormattedName : m.body; // em mídia, body é a miniatura
    return { msg_chave: delChave(o.revokeMsgKey), aviso_chave: delChave(o.newMsgKey) || null, conversa: nome(() => chat.formattedTitle) || nome(() => chat.name) || m.notifyName || null,
      grupo: /@g\.us/.test(String(rem)), autor: m.notifyName || null, tipo: m.type === 'chat' ? 'text' : m.type, texto: typeof texto === 'string' ? texto.slice(0, 60000) : null,
      enviada_em: m.t ? new Date(m.t * 1000).toISOString() : null, apagada_em: new Date(o.revokeTimestamp ? o.revokeTimestamp * 1000 : Date.now()).toISOString(), arquivo_nome: m.filename || null };
  }
  function delHttp(method, path, data, tipo, extra) {
    const sb = getSb();
    return sbToken().then(tok => new Promise((ok, no) => GM_xmlhttpRequest({ method, url: sb.url.replace(/\/+$/, '') + path, data, timeout: 60000,
      headers: Object.assign({ apikey: sb.key, Authorization: 'Bearer ' + tok, 'Content-Type': tipo }, extra || {}),
      onload: r => (r.status < 300 || r.status === 409 ? ok(r) : no(new Error('nuvem ' + r.status))), onerror: () => no(new Error('sem conexão')), ontimeout: () => no(new Error('demorou')) })));
  }
  // fila só com as apagadas que ainda não subiram (sem rede ou sessão vencida)
  let delSubindo = null;
  function delSubir() { return delSubindo || (delSubindo = delSubirJa().finally(() => { delSubindo = null; })); }
  async function delSubirJa() {
    if (!getSb() || !GM_getValue('del_fila', []).length) return;
    await sbToken(); const uid = (getSb() || {}).uid; if (!uid) return;
    // repete até esvaziar: outra exclusão pode entrar na fila durante o envio
    for (let n = 0; n < 20; n++) {
      const lote = GM_getValue('del_fila', []).slice(0, 50);
      if (!lote.length) return;
      await delHttp('POST', '/rest/v1/wa_apagadas?on_conflict=user_id,msg_chave', JSON.stringify(lote.map(x => Object.assign({ user_id: uid }, x))), 'application/json', { Prefer: 'resolution=ignore-duplicates,return=minimal' });
      const foi = new Set(lote.map(x => x.msg_chave));
      GM_setValue('del_fila', GM_getValue('del_fila', []).filter(x => !foi.has(x.msg_chave)));
    }
  }
  async function delArquivo(item, m) {
    if (!delMidia.has(m.type) || !m.directPath || !m.mediaKey || Number(m.size) > 15 * 1048576) return;
    const dm = sinMod('WAWebDownloadManager').downloadManager;
    const qpl = new Proxy({}, { get: (t, p) => (p === 'then' ? undefined : () => undefined) });
    const ab = new AbortController(); setTimeout(() => ab.abort(), 60000);
    const buf = await dm.downloadAndMaybeDecrypt({ directPath: m.directPath, encFilehash: m.encFilehash, filehash: m.filehash, mediaKey: m.mediaKey, mediaKeyTimestamp: m.mediaKeyTimestamp, type: m.type, mimetype: m.mimetype, signal: ab.signal, downloadQpl: qpl });
    const mime = String(m.mimetype || 'application/octet-stream').split(';')[0], blob = new Blob([buf], { type: mime });
    if (!blob.size) return;
    item.blob = blob; item.arquivo_mime = mime; item.arquivo_kb = Math.ceil(blob.size / 1024);
    if (!getSb()) return;
    await delSubir(); await sbToken();
    const uid = getSb().uid, nome = uid + '/' + item.msg_chave;
    await delHttp('POST', '/storage/v1/object/wa-apagadas/' + nome, blob, mime);
    await delHttp('PATCH', `/rest/v1/wa_apagadas?user_id=eq.${uid}&msg_chave=eq.${encodeURIComponent(item.msg_chave)}`, JSON.stringify({ arquivo: nome, arquivo_mime: mime, arquivo_kb: item.arquivo_kb }), 'application/json', { Prefer: 'return=minimal' });
  }
  function delErro(e) { delOk.erros++; delOk.ultimoErro = String((e && e.message) || e).replace(/\d{6,}/g, '#').slice(0, 120); }
  function delGuardar(achadas) {
    for (const a of achadas) {
      const linha = delMontar(a);
      if (!linha.msg_chave || delNuvem.itens.some(x => x.msg_chave === linha.msg_chave)) continue;
      if (!linha.texto && !delMidia.has(a.m.type)) { delOk.semTexto++; continue; }
      const item = Object.assign({ local: true }, linha);
      delNuvem.itens.unshift(item); delIndexar(); delOk.guardadas++;
      if (getSb()) { const f = GM_getValue('del_fila', []); f.push(linha); GM_setValue('del_fila', f.slice(-200)); }
      delArquivo(item, a.m).catch(delErro);
    }
    delSubir().catch(delErro);
  }
  function delLigar() {
    if (gzDup || !gzSouDono() || !document.getElementById('pane-side')) return;
    let sep = false; try { const b = sinMod('WAWebBackendRuntime'); sep = !!(b && b.isWebDiBackendEnabled()); } catch (_) {}
    const espera = orig => async function (ordens) {
      if (ui.antiDelete !== false && Array.isArray(ordens)) {
        try { delGuardar(await Promise.race([delLer(ordens), new Promise((_, no) => setTimeout(() => no(new Error('leitura demorou')), 2500))])); } catch (e) { delErro(e); }
      }
      return orig.apply(this, arguments);
    };
    const r = DEL_FN.map(f => sinTrocar('WAWebDBProcessRevokeMsgs', f, espera));
    delOk.ligado = r[0] && !!sinMod('WAWebSchemaMessage') && !sep;
  }
  let delTick = 0;
  setInterval(() => { delTick++; if (!delOk.ligado || delTick % 10 === 0) safe('apagadas-origem', delLigar); if (delTick % 60 === 0) delSubir().catch(delErro); }, 1000);
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow.__GZ_TEST__) unsafeWindow.__GZ_TEST__.del = { delOk, delNuvem, delLer, delMontar, delLigar };

})();
