import { useId } from 'react';

type SketchProps = { styleKey: string; accent?: string; className?: string };

function Coast({ accent }: { accent: string }) {
  return <>
    <rect width="480" height="270" fill="#f7dcc0" />
    <circle cx="145" cy="109" r="70" fill="#ff946b" />
    <path fill="#fff2d7" d="M0 84h191l-30-6h-34q-21-19-48-6L58 62H0zm235-21h245V45h-74q-28-17-60 6l-43 5z"/>
    <path fill="#abbbaf" d="M0 149l51-31 45 12 29 24 28 9H0zm480-48-47-9-45 33-28 6-19 30h139z"/>
    <path fill="#356074" d="M0 140l24-9 17-13 21 18 67 23H0z"/>
    <path fill="#328c94" d="M0 157h480v113H0z"/>
    <path fill="#fac094" d="M104 158h87l-54 7 56 2-79 4 34 3-70 4 91 4-32 3h34l-68 6 55 2-47 6-37 2 63 6-33 5 17-1 64-6-29-3 47-9-22-6 45-6-46-4 23-7-40-4z"/>
    <path fill="#12384a" d="M480 116l-37 2-21 14-39-3-64 15-21-3-40 26-6 31-33 11-34 36-49 25h344z"/>
    <path fill={accent} d="M480 108l-45 8-42 16-28-6-74 12-33 29 51-14 9 15 34-20 28 6 54-8 46-15z"/>
    <path fill="#275263" d="M291 162l-22 37-29 6-25 23 54-14 1-11 26-7zm102 6-10 18-45 24-21 32 49-21 12-21 32-24 37-19z"/>
    <g fill="#fff7df">
      <path d="M301 136l9-69h20l8 67z"/><rect x="337" y="109" width="31" height="24"/>
    </g>
    <path fill="#e3583b" d="M309 76h22l2 15h-26zm-4 32h30l2 14h-34zm27 4 19-14 20 14z"/>
    <path fill="#102f40" d="M303 65h34v6h-34zm5-6V45l12-8 12 8v14zM320 25v15h-2V25zm-4 103h7v9h-7zm33-11h6v7h-6z"/>
    <path fill="#ffdc83" d="M313 48h14v9h-14z"/>
    <g fill="none" strokeLinecap="round" strokeWidth="2.6">
      <path d="M73 100q7-4 15 3 5-11 15-11m124-19q9-4 16 5 8-10 17-8m-67-40q6-3 9 3 6-8 12-6" stroke="#14334a"/>
      <path d="M9 169h51m151 9h27M16 212q20-6 39-1t36 0m-65 32q35-8 60-1t61-1m-76-13h83m13-26h20" stroke="#f4e6c4"/>
    </g>
    <path fill="#fdf1cd" d="M86 191l-21 1 21-26zm3-17v18h12z"/><path d="M61 194h42l-9 6H69z" fill="#15394c"/>
  </>;
}

function Valley({ accent }: { accent: string }) {
  return <>
    <rect width="480" height="270" fill="#f8d89c"/>
    <circle r="60" cx="301" cy="86" fill="#fffbde"/>
    <path fill="#eea671" d="M0 114 100 43l52 28 30-16 62 60 42-16 49 13 58-57 87 41v138H0z"/>
    <path fill="#bd755b" d="M0 96 66 55l47 37 37 12 33-25 45 26 49 32 51-16 21 7 78-64 53 14v152H0z"/>
    <path fill="#835b58" d="M0 95l60 8 58 35 39 4 43 23 55-8 59 6 92-54 74-13v174H0z"/>
    <path fill={accent} d="M0 116q81 19 127 46t124 23q75 4 151-43t78-26v154H0z"/>
    <path fill="#e0d5a0" d="M213 184q120 1 63 13-55 10-9 13t52 12q0 6-52 16l25 32h-97q-10-28 50-39t2-16q-51-5-2-18t-32-13"/>
    <path fill="#123d42" d="M0 172q71 0 127 38t87 60H0zm480 8q-129 19-195 90h195z"/>
    <path fill="#0c283a" d="M0 189q78 6 169 81H0zm480 33q-66-7-155 48h155z"/>
    {[[13,202,1.3],[63,228,1.5],[89,244,1],[130,243,.68],[161,252,.4],[352,250,.8],[393,238,1],[425,224,1.4],[462,230,1.8]].map(([x,y,s],i) =>
      <path key={i} fill="#0c283a" transform={`translate(${x} ${y}) scale(${s})`} d="M0-97l-14 41 8-2-17 27 11-2-21 31 66 1-21-32 11 2L6-58l8 2z"/>)}
    <g stroke="#644640" strokeWidth="2" fill="none" strokeLinecap="round">
      <path d="M222 48q10-6 17 2 6-11 15-9m3-13q5-3 9 1 4-6 11-6m-2 42q5-3 8 2 4-8 10-8"/>
    </g>
  </>;
}

function Orbit({ accent }: { accent: string }) {
  return <>
    <rect width="480" height="270" fill="#14263a"/>
    <g stroke="#345069" strokeWidth="0.75" fill="none">
      {Array.from({ length: 21 }, (_, i) => <path key={i} d={`M${i * 24} 0v270 M0 ${i * 24}h480`} />)}
    </g>
    <g fill="#ebeada">{Array.from({ length: 52 }, (_, i) => <circle key={i} cx={(i * 73 + i * i * 3) % 480} cy={(i * 41 + 13) % 270} r={1 + i % 3 * 0.38} />)}</g>
    <g transform="rotate(-23 252 135)">
      <ellipse cx="252" cy="135" rx="219" ry="57" fill="none" stroke="#83bdbd" strokeWidth="2"/>
      <circle cx="252" cy="135" r="92" fill={accent} stroke="#fff1d2" strokeWidth="2.3"/>
      <path d="M229 46a92 92 0 0 1 0 178q113-78 0-178" fill="#1e4661"/>
      <path d="M176 84q88 23 151 0m-162 24q84 24 173 0m-176 31q76 23 180 1m-172 31q89 23 164 1m-144 29q72 14 124 0" stroke="#8fd5c8" strokeWidth="2.4" fill="none"/>
      <path d="M70 141c37 57 310 67 370-3" fill="none" stroke="#f2ba7a" strokeWidth="12" strokeLinecap="round"/>
      <path d="M44 144c22 67 401 84 425-3" fill="none" stroke="#fff1d2" strokeWidth="2"/>
    </g>
    <circle cx="92" cy="68" r="28" fill="#e58261"/><path d="M91 40a28 28 0 0 1 0 56q33-24 0-56" fill="#a74b46"/>
    <path d="M383 40v23m-11-11h22M60 128v20m-10-10h20m345 46v23m-12-11h24" stroke="#f4d494" strokeWidth="3"/>
  </>;
}

/** Original editorial sketches shared with the project shelf. */
export function StyleSketch({ styleKey, accent, className }: SketchProps) {
  const scene = styleKey === 'paper' ? 1 : styleKey === 'cinematic' ? 2 : Number(styleKey);
  const grain = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const colour = /^#[a-f0-9]{6}$/i.test(accent ?? '') ? accent! : '#19817a';
  return (
    <svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" viewBox="0 0 480 270" preserveAspectRatio="xMidYMid slice" width="100%" height="100%" className={className}>
      <defs><pattern id={grain} width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r=".8" fill="#fff" opacity=".16"/></pattern></defs>
      {scene === 1 ? <Valley accent={colour}/> : scene === 2 ? <Orbit accent={colour}/> : <Coast accent={colour}/>}
      <rect width="480" height="270" fill={`url(#${grain})`}/>
    </svg>
  );
}
