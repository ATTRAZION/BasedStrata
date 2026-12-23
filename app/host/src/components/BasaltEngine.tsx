import { useEffect, useState } from 'react';
import { api } from '../lib/client';
import { tr } from '../lib/i18n';
import { go, selectRemoteModel } from '../lib/store';
import { Btn, Dialog, ErrorNotice, Icon, Select } from './ui';

interface BasaltSampling {
    temperature: number;
    top_p: number;
    top_k: number;
    min_p: number;
    presence_penalty: number;
    frequency_penalty: number;
    repetition_penalty: number;
    penalty_last_n: number;
    seed: number;
}

interface BasaltSettings {
    context: number;
    drafting: 'auto' | 'off';
    profile: 'work' | 'performance';
    vision: boolean;
    ramReserve: number;
    vramReserve: number;
    idleUnload: number;
    sampling: BasaltSampling | null;
    reasoningEffort: string;
    reasoningBudget: number;
    thinkingLoop: number;
    kv: string;
    kvResident: number;
    parallel: number;
    expertCache: number;
    mmapExperts: boolean;
    residentExperts: boolean;
    spec: number;
    prefill: string;
    suffixDraft: number;
    ropeScaling: string;
    ropeScale: number;
    grammar: boolean;
    fitMaxTokens: boolean;
}

/** What the sampling sliders show while the group is off: the request then takes the model file's own defaults. */
const SAMPLING_FALLBACK: BasaltSampling = {
    temperature: 0.6, top_p: 0.95, top_k: 40, min_p: 0,
    presence_penalty: 0, frequency_penalty: 0, repetition_penalty: 1.05,
    penalty_last_n: 64, seed: -1,
};

interface BasaltModel { id: string; name: string; contextMax: number; packagePath: string; packageMissing: boolean }
interface BasaltState {
    configured: boolean;
    connectionId: string;
    model: { id: string; name: string; contextMax: number };
    models: BasaltModel[];
    action?: 'starting' | 'stopping' | 'loading' | 'switching';
    running: boolean;
    loaded: boolean;
    loading: boolean;
    settings: BasaltSettings;
    presets: { name: string; values: BasaltSettings }[];
    contexts: number[];
    pendingSettings: boolean;
    packagePath: string;
}

export function BasaltEngine() {
    const [status, setStatus] = useState<BasaltState>();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [draft, setDraft] = useState<BasaltSettings>();
    const [dialog, setDialog] = useState<'advanced' | 'package' | 'preset'>();
    const [tab, setTab] = useState<'sampling' | 'engine' | 'memory'>('sampling');
    const [presetName, setPresetName] = useState('');
    useEffect(() => {
        let disposed = false;
        let timer: ReturnType<typeof setTimeout>;
        const abort = new AbortController();
        async function refresh() {
            try {
                const next = await api.get<BasaltState>('/api/basalt', abort.signal);
                if (disposed) return;
                setStatus(next);
                if (!next.configured) return;
            } catch { /* The next read can recover after the host restarts. */ }
            if (!disposed) timer = setTimeout(refresh, 1800);
        }
        void refresh();
        return () => { disposed = true; abort.abort(); clearTimeout(timer); };
    }, []);
    if (!status?.configured) return null;
    const current = status;
    const values = draft ?? current.settings;
    const busy = pending || !!current.action || current.loading;
    const dirty = draft != null && JSON.stringify(values) !== JSON.stringify(current.settings);
    const needsApply = dirty || current.pendingSettings;
    const sampling = values.sampling ?? SAMPLING_FALLBACK;
    const changeValues = (patch: Partial<BasaltSettings>) => setDraft({ ...values, ...patch });
    const changeSampling = (patch: Partial<BasaltSampling>) => changeValues({ sampling: { ...sampling, ...patch } });
    function reserveLabel(profile: BasaltSettings['profile'], ram: number, vram: number) {
        const selected = values.profile === profile;
        return `${((selected ? values.ramReserve : ram) / 1024).toLocaleString()} GiB RAM · ${(selected ? values.vramReserve : vram).toLocaleString()} MiB VRAM`;
    }
    async function changeModel(id: string) {
        if (id === current.model.id) return;
        setPending(true);
        setError('');
        try { setStatus(await api.post<BasaltState>('/api/basalt/model', { model: id })); setDraft(undefined); }
        catch (err) { setError(err instanceof Error ? err.message : String(err)); }
        finally { setPending(false); }
    }
    async function change(action: 'start' | 'stop' | 'load' | 'save' | 'preset') {
        setPending(true);
        setError('');
        try {
            if ((dirty && action !== 'stop') || action === 'preset') {
                setStatus(await api.post<BasaltState>('/api/basalt/settings', {
                    values, ...(action === 'preset' ? { preset: presetName } : {}),
                }));
                setDraft(undefined);
            }
            if (action === 'preset') {
                setPresetName('');
                setDialog(undefined);
            } else if (action === 'save') setDialog(undefined);
            else setStatus(await api.post<BasaltState>('/api/basalt/' + action, {}));
        }
        catch (err) { setError(err instanceof Error ? err.message : String(err)); }
        finally { setPending(false); }
    }
    function chat() {
        selectRemoteModel({ connectionId: current.connectionId, modelId: current.model.id });
        go('chat');
    }
    function slider(id: keyof BasaltSampling, label: string, min: number, max: number, step: number, hint: string) {
        return <div className="sampling-field" key={id}>
            <div className="row row--between"><label htmlFor={`basalt-${id}`} className="strong">{tr(label)}</label><output htmlFor={`basalt-${id}`}>{Number(sampling[id]).toFixed(step < 1 ? 2 : 0)}</output></div>
            <input id={`basalt-${id}`} type="range" className="st-slider" min={min} max={max} step={step} value={Number(sampling[id])}
                disabled={busy || !values.sampling} onChange={e => changeSampling({ [id]: Number(e.target.value) })}/>
            <p className="small muted">{tr(hint)}</p>
        </div>;
    }
    function numberSetting(label: string, hint: string, min: number, max: number, step: number, value: number, onChange: (value: number) => void) {
        return <label className="input-field" key={label}><span>{tr(label)}</span>
            <input className="st-input" type="number" min={min} max={max} step={step} value={value} disabled={busy}
                onChange={e => onChange(Number(e.target.value))}/>
            <small className="muted">{tr(hint)}</small>
        </label>;
    }
    function selectSetting(label: string, value: string, options: { value: string; label: string }[], onChange: (value: string) => void) {
        return <div className="native-choice__col" key={label}><span className="native-choice__label">{tr(label)}</span>
            <Select ariaLabel={tr(label)} value={value} disabled={busy} translateLabels={false} options={options}
                onChange={onChange}/>
        </div>;
    }
    function toggleSetting(label: string, hint: string, on: boolean, onChange: () => void) {
        return <div className="response-projection" key={label}>
            <div><strong>{tr(label)}</strong><p className="small muted">{tr(hint)}</p></div>
            <button className="st-toggle" role="switch" aria-label={tr(label)} aria-checked={on} disabled={busy}
                onClick={onChange}/>
        </div>;
    }
    const label = current.action === 'starting' ? 'Starting Basalt…' :
        current.action === 'switching' ? 'Switching model…' :
        current.action === 'stopping' ? 'Stopping Basalt…' :
        current.loading || current.action === 'loading' ? 'Loading model weights…' : current.loaded ? 'Model loaded' :
        current.running ? 'Ready. Model loads on the first message.' : 'Stopped';
    return <section className="st-card native-choice basalt-engine" aria-label="Basalt">
        <h2 className="h4">Basalt</h2>
        <div className="native-choice__head">
            <span className="native-choice__label">{tr("Version")}</span>
            <div className="native-choice__tools">
                <Select ariaLabel={tr("Saved settings")} value="" disabled={busy} translateLabels={false}
                    options={[{ value: '', label: tr("Saved settings") }, ...current.presets.map((preset, i) => ({ value: String(i), label: preset.name })), { value: 'save', label: tr("Save Basalt preset") }]}
                    onChange={key => {
                        if (key === 'save') setDialog('preset');
                        else if (key !== '') setDraft(current.presets[Number(key)].values);
                    }}/>
                <Btn icon="models" size="sm" variant="ghost" onClick={() => setDialog('package')}>{tr("Manage models")}</Btn>
            </div>
        </div>
        <div className="native-choice__row">
            <div className="native-choice__col basalt-engine__model">
                <span className="native-choice__label">{tr("Model")}</span>
                <Select ariaLabel={tr("Basalt model")} value={current.model.id} disabled={busy}
                    translateLabels={false}
                    options={current.models.map(model => ({ value: model.id,
                        label: `${model.name}${model.packageMissing ? ` · ${tr("File missing")}` : ''}`, title: model.name }))}
                    onChange={id => void changeModel(id)}/>
                <small className="muted basalt-engine__modelpath">{current.packagePath}</small>
            </div>
        </div>
        <div className="native-choice__row">
            <div className="native-choice__col"><span className="native-choice__label">{tr("Conversation context")}</span>
                <Select ariaLabel={tr("Basalt conversation context")} value={String(values.context)} disabled={busy}
                    options={current.contexts.map(context => ({ value: String(context), label: `${context / 1024}K` }))}
                    onChange={context => changeValues({ context: Number(context) })}/>
                {values.context > 262144 ? <small className="muted">{tr("384K extends the model with YaRN.")}</small> : null}
            </div>
            <div className="native-choice__col"><span className="native-choice__label">{tr("Drafting")}</span>
                <Select ariaLabel={tr("Basalt drafting")} value={values.drafting} disabled={busy}
                    options={[{ value: 'auto', label: 'Auto (recommended)' }, { value: 'off', label: 'Off' }]}
                    onChange={drafting => changeValues({ drafting })}/>
            </div>
            <div className="native-choice__col"><span className="native-choice__label">{tr("Computer use")}</span>
                <div className="native-resource-choice">
                    <button disabled={busy} aria-pressed={values.profile === 'work'} data-selected={values.profile === 'work'}
                        onClick={() => changeValues({ profile: 'work', ramReserve: 10240, vramReserve: 1344 })}>
                        <Icon name="computer" size={20}/><span><strong>{tr("Leave room for my work")}</strong><small>{reserveLabel('work', 10240, 1344)}</small></span>
                    </button>
                    <button disabled={busy} aria-pressed={values.profile === 'performance'} data-selected={values.profile === 'performance'}
                        onClick={() => changeValues({ profile: 'performance', ramReserve: 6144, vramReserve: 1024 })}>
                        <Icon name="bolt" size={20}/><span><strong>{tr("Full performance")}</strong><small>{reserveLabel('performance', 6144, 1024)}</small></span>
                    </button>
                </div>
            </div>
        </div>
        <div className="native-image-reading"><label><input type="checkbox" checked={values.vision} disabled={busy} onChange={event => changeValues({ vision: event.target.checked })}/><span><strong>{tr("Read pictures")}</strong></span></label></div>
        <p className="small" role="status">{tr(label)}</p>
        {needsApply ? <p className="small muted">{tr("Apply the Basalt settings without loading weights, or load the model.")}</p> : null}
        <div className="native-model-actions">
            <Btn icon="gauge" disabled={busy} onClick={() => { setTab('sampling'); setDialog('advanced'); }}>{tr("Configure Basalt")}</Btn>
            {!current.running || needsApply ? <Btn disabled={busy} onClick={() => void change('start')}>{tr(current.running ? 'Apply Basalt settings' : 'Prepare Basalt')}</Btn> : null}
            {current.running && !needsApply ? <Btn disabled={busy} onClick={chat}>{tr("Use in chat")}</Btn> : null}
            {current.running ? <Btn disabled={busy} onClick={() => void change('stop')}>{tr("Stop Basalt")}</Btn> : null}
            {!current.loaded || needsApply ? <Btn variant="primary" icon="models" disabled={busy} onClick={() => void change('load')}>{tr("Load model")}</Btn> : null}
        </div>
        {error ? <ErrorNotice message={error}/> : null}
        <Dialog open={dialog === 'package'} compact className="dialog--engine" title={tr("Manage models")} onClose={() => setDialog(undefined)}>
            <div className="stack stack--sm">
                {current.models.map(model => <div key={model.id}>
                    <p>{model.name}{model.packageMissing ? ` · ${tr("File missing")}` : ''}</p>
                    <p className="small muted" style={{ overflowWrap: 'anywhere' }}>{model.packagePath}</p>
                </div>)}
            </div>
        </Dialog>
        <Dialog open={dialog === 'advanced'} wide className="dialog--engine" title={tr("Configure Basalt")} onClose={() => { if (!pending) setDialog(undefined); }}
            actions={<Btn variant="primary" disabled={pending} onClick={() => void change('save')}>{tr("Save")}</Btn>}>
            <div className="editor-tabs" role="tablist" aria-label={tr("Basalt settings sections")}>
                {(['sampling', 'engine', 'memory'] as const).map(value => <button key={value} role="tab" aria-selected={tab === value}
                    onClick={() => setTab(value)}>{tr(value === 'sampling' ? 'Sampling' : value === 'engine' ? 'Engine' : 'Memory')}</button>)}
            </div>
            {tab === 'sampling' ? <div className="stack stack--sm">
                <label className="native-image-reading"><input type="checkbox" checked={values.sampling != null} disabled={busy}
                    onChange={event => changeValues({ sampling: event.target.checked ? { ...SAMPLING_FALLBACK } : null })}/>
                    <span><strong>{tr("Custom sampling")}</strong><small>{tr("Off takes the defaults stored in the model file. On sends these values with every request that names none.")}</small></span>
                </label>
                {slider('temperature', 'Temperature', 0, 2, 0.05, 'Lower is focused; higher is more varied. Zero is greedy.')}
                {slider('top_p', 'Top-p', 0.05, 1, 0.01, 'Keeps the smallest set of tokens reaching this probability. 1 turns it off.')}
                {slider('top_k', 'Top-k', 0, 200, 1, 'Candidate tokens. Zero or -1 turns this limit off.')}
                {slider('min_p', 'Min-p', 0, 1, 0.01, 'Drops tokens below this share of the likeliest token.')}
                {slider('presence_penalty', 'Presence penalty', -2, 2, 0.05, 'Pushes already-used tokens out. Zero is off.')}
                {slider('frequency_penalty', 'Frequency penalty', -2, 2, 0.05, 'Penalises tokens by how often they appeared. Zero is off.')}
                {slider('repetition_penalty', 'Repetition penalty', 0.5, 2, 0.01, 'Above 1 discourages repeated text.')}
                <div className="sampling-number-grid">
                    <label className="input-field"><span>{tr("Penalty window (tokens)")}</span>
                        <input className="st-input" type="number" min={0} max={4096} step={1} value={sampling.penalty_last_n} disabled={busy || !values.sampling}
                            onChange={e => changeSampling({ penalty_last_n: Number(e.target.value) })}/>
                        <small className="muted">{tr("How far back the penalties look. The engine's window holds at most 4096.")}</small>
                    </label>
                    <label className="input-field"><span>{tr("Seed")}</span>
                        <input className="st-input" type="number" min={-1} max={2147483647} step={1} value={sampling.seed} disabled={busy || !values.sampling}
                            onChange={e => changeSampling({ seed: Number(e.target.value) })}/>
                        <small className="muted">{tr("−1 draws a new seed; any other number makes a sampled reply reproducible.")}</small>
                    </label>
                </div>
                <h3 className="h4">{tr("Thinking")}</h3>
                <div className="native-choice__row">
                    {selectSetting('Reasoning effort', values.reasoningEffort, [
                        { value: '', label: tr("Model default") },
                        { value: 'none', label: 'None' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' },
                        { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' }, { value: 'max', label: 'Max' },
                    ], reasoningEffort => changeValues({ reasoningEffort }))}
                </div>
                <div className="sampling-number-grid">
                    {numberSetting('Thinking budget (tokens)', 'Zero leaves the thinking unbudgeted.', 0, 1048576, 256, values.reasoningBudget, reasoningBudget => changeValues({ reasoningBudget }))}
                    {numberSetting('End repeated thinking after', 'Ends thinking when one token repeats this many times. Zero turns it off.', 0, 1048576, 32, values.thinkingLoop, thinkingLoop => changeValues({ thinkingLoop }))}
                </div>
            </div> : null}
            {tab === 'engine' ? <div className="stack stack--sm">
                <div className="native-choice__row">
                    {selectSetting('KV cache', values.kv, [
                        { value: 'fp16', label: 'FP16' }, { value: 'int8', label: 'INT8' }, { value: 'nvfp4', label: 'NVFP4' },
                        { value: 'q4_0', label: 'Q4_0' }, { value: 'k8v4', label: 'K8V4' }, { value: 'fp8', label: 'FP8' },
                    ], kv => changeValues({ kv }))}
                    {selectSetting('Prompt chunk', values.prefill, [
                        { value: 'auto', label: 'Auto' }, { value: '8192', label: '8192 tokens' },
                        { value: '16384', label: '16384 tokens' }, { value: '32768', label: '32768 tokens' },
                    ], prefill => changeValues({ prefill }))}
                    {selectSetting('RoPE scaling', values.ropeScaling, [
                        { value: 'auto', label: 'Auto (recommended)' }, { value: 'none', label: 'None' },
                        { value: 'linear', label: 'Linear' }, { value: 'yarn', label: 'YaRN' },
                    ], ropeScaling => changeValues({ ropeScaling }))}
                </div>
                <div className="sampling-number-grid">
                    {numberSetting('Request slots', 'Requests served at once. The context is shared between them.', 1, 8, 1, values.parallel, parallel => changeValues({ parallel }))}
                    {numberSetting('KV cells kept in VRAM', 'Zero keeps the whole KV cache where the engine puts it.', 0, 1048576, 1024, values.kvResident, kvResident => changeValues({ kvResident }))}
                    {numberSetting('Expert cache slots', 'Experts kept in VRAM. Zero lets the engine take what fits.', 0, 65536, 8, values.expertCache, expertCache => changeValues({ expertCache }))}
                    {numberSetting('Draft window', 'Tokens verified per drafting step. Zero uses the model file’s own; Qwen4-35B-A3B goes up to 32.', 0, 32, 1, values.spec, spec => changeValues({ spec }))}
                    {numberSetting('Prompt lookup window', 'Fills a draft from an earlier repeat of at least this many tokens. Zero uses the drafter alone.', 0, 64, 1, values.suffixDraft, suffixDraft => changeValues({ suffixDraft }))}
                    {numberSetting('RoPE scale', 'Factor for Linear or YaRN. Zero uses 1.', 0, 16, 0.25, values.ropeScale, ropeScale => changeValues({ ropeScale }))}
                </div>
                {toggleSetting('Keep experts in RAM', 'Holds the experts the GPU does not hold in page-locked RAM. Falls back to a file mapping when RAM is short.', values.residentExperts, () => changeValues({ residentExperts: !values.residentExperts }))}
                {toggleSetting('Memory-map the model', 'Reads experts from disk on demand instead of copying them into RAM.', values.mmapExperts, () => changeValues({ mmapExperts: !values.mmapExperts }))}
                {toggleSetting('Hold tools and JSON to their schema', 'Tool calls and JSON formats are enforced inside the engine.', values.grammar, () => changeValues({ grammar: !values.grammar }))}
                {toggleSetting('Fit output to the context', 'Clamps max output tokens to the room left instead of refusing the request.', values.fitMaxTokens, () => changeValues({ fitMaxTokens: !values.fitMaxTokens }))}
            </div> : null}
            {tab === 'memory' ? <div className="stack stack--sm">
                <label className="input-field"><span>{tr("Basalt RAM reserve (MiB)")}</span><input className="st-input" type="number" min={4096} max={32768} step={128} value={values.ramReserve} onChange={e => changeValues({ ramReserve: Number(e.target.value) })}/></label>
                <label className="input-field"><span>{tr("Basalt VRAM reserve (MiB)")}</span><input className="st-input" type="number" min={1024} max={8192} step={64} value={values.vramReserve} onChange={e => changeValues({ vramReserve: Number(e.target.value) })}/></label>
                <label className="input-field"><span>{tr("Unload after idle (seconds, 0 to disable)")}</span><input className="st-input" type="number" min={0} max={86400} value={values.idleUnload} onChange={e => changeValues({ idleUnload: Number(e.target.value) })}/></label>
            </div> : null}
            {error ? <ErrorNotice message={error}/> : null}
        </Dialog>
        <Dialog open={dialog === 'preset'} compact className="dialog--engine" title={tr("Save Basalt preset")} onClose={() => { if (!pending) setDialog(undefined); }}
            actions={<Btn variant="primary" disabled={pending || !presetName.trim()} onClick={() => void change('preset')}>{tr("Save")}</Btn>}>
            <label className="input-field"><span>{tr("Preset name")}</span><input className="st-input" value={presetName} maxLength={60} onChange={e => setPresetName(e.target.value)}/></label>
            {error ? <ErrorNotice message={error}/> : null}
        </Dialog>
    </section>;
}
