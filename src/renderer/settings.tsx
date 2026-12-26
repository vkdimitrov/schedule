/** Settings and the plain-language description of the rules. */
import { useEffect, useState } from 'preact/hooks';
import { SLOT_CODE, SLOT_NAME, slotTime } from '../core/labels.ts';
import type { AppData, Norms, Settings } from '../core/types.ts';
import { ALL_SLOTS, DEFAULT_HALF_MIX, DEFAULT_NORMS, isOnCall } from '../core/types.ts';
import type { AppStore } from './store.ts';
import type { ToastSpec } from './ui.tsx';
import { Icon, Modal } from './ui.tsx';

/** Choices for the generation time; the default is 60. */
const SOLVE_SECONDS = [20, 40, 60, 120, 240];

function NumberField({ value, min, max, integer, label, onChange }: { value: number; min: number; max: number; integer?: boolean; label?: string; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const accept = (raw: string): number | null => {
    const v = Number(raw.replace(',', '.'));
    return raw.trim() !== '' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v)) ? v : null;
  };
  return (
    <input
      class={`input num${accept(text) === null ? ' invalid' : ''}`}
      inputMode={integer ? 'numeric' : 'decimal'}
      aria-label={label}
      value={text}
      onInput={(e) => {
        const raw = e.currentTarget.value;
        setText(raw);
        const v = accept(raw);
        if (v !== null && v !== value) onChange(v);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

export function SettingsPage({ store, dataPath, version, toast }: { store: AppStore; dataPath: string; version: string; toast: (spec: ToastSpec) => void }) {
  const settings = store.data.settings;
  const [restoring, setRestoring] = useState<AppData | null>(null);
  const set = (patch: Partial<Settings>, merge?: string): void => store.update((d) => ({ ...d, settings: { ...d.settings, ...patch } }), merge ? { merge } : undefined);
  const setNorm = (key: keyof Norms, v: number): void => set({ defaultNorms: { ...settings.defaultNorms, [key]: v } }, `default-norm-${key}`);
  const mix = settings.halfMix ?? DEFAULT_HALF_MIX;

  const backup = async (): Promise<void> => {
    const res = await window.api.saveBackup();
    if (res.saved) toast({ kind: 'ok', text: `Резервното копие е записано: ${res.path}`, actions: [{ label: 'Покажи в папката', run: () => void window.api.showInFolder(res.path) }] });
    else if (res.error) toast({ kind: 'error', text: res.error });
  };

  const pickRestore = async (): Promise<void> => {
    const res = await window.api.restoreBackup();
    if (res.restored && res.data) setRestoring(res.data);
    else if (res.error) toast({ kind: 'error', text: res.error });
  };

  return (
    <div class="page scroll">
      <div class="narrow settings">
        <div class="card">
          <h3>Заглавие на графика</h3>
          <p class="desc">Името на клиниката или отделението се изписва в заглавието на файла за Excel.</p>
          <input
            class="input"
            style={{ width: 'min(520px, 100%)' }}
            placeholder="напр. Клиника по вътрешни болести"
            value={settings.clinicName ?? ''}
            maxLength={200}
            onInput={(e) => {
              const clinicName = e.currentTarget.value;
              set({ clinicName }, 'clinic-name');
            }}
          />
        </div>

        <div class="card">
          <h3>Месечна норма по подразбиране</h3>
          <p class="desc">Часовете са цел, а не твърда граница: програмата разпределя часовете справедливо, възможно най-близо до нормата. За отделен месец нормата може да се смени направо в графика. Всеки работен ден в отпуск намалява нормата пропорционално.</p>
          <div class="field-row">
            <label>
              Клиницист, пълен щат <NumberField value={settings.defaultNorms.full} min={0} max={744} onChange={(v) => setNorm('full', v)} /> ч.
            </label>
            <label>
              Клиницист, половин щат <NumberField value={settings.defaultNorms.half} min={0} max={744} onChange={(v) => setNorm('half', v)} /> ч.
            </label>
            <label>
              Кабинетен лекар <NumberField value={settings.defaultNorms.cabinet} min={0} max={744} onChange={(v) => setNorm('cabinet', v)} /> ч.
            </label>
            <label>
              Специализант <NumberField value={settings.defaultNorms.resident} min={0} max={744} onChange={(v) => setNorm('resident', v)} /> ч.
            </label>
            {(settings.defaultNorms.full !== DEFAULT_NORMS.full ||
              settings.defaultNorms.half !== DEFAULT_NORMS.half ||
              settings.defaultNorms.cabinet !== DEFAULT_NORMS.cabinet ||
              settings.defaultNorms.resident !== DEFAULT_NORMS.resident) && (
              <button class="linkish" onClick={() => set({ defaultNorms: { ...DEFAULT_NORMS } })}>
                върни 160 / 80 / 160 / 160
              </button>
            )}
          </div>
        </div>

        <div class="card">
          <h3>Време за съставяне на графика</h3>
          <p class="desc">Колко дълго програмата да търси по-добро разпределение. По-дълго търсене дава по-равномерен график. Търсенето спира по-рано само когато е сигурно, че по-добър график няма, и може да се прекъсне по всяко време, като се вземе най-добрият график до момента.</p>
          <div class="field-row">
            <label>
              Най-много
              <select class="select" value={String(settings.solveSeconds)} onChange={(e) => set({ solveSeconds: Number(e.currentTarget.value) })}>
                {SOLVE_SECONDS.map((s) => (
                  <option value={String(s)}>{s} секунди</option>
                ))}
                {!SOLVE_SECONDS.includes(settings.solveSeconds) && <option value={String(settings.solveSeconds)}>{settings.solveSeconds} секунди</option>}
              </select>
            </label>
          </div>
        </div>

        <div class="card">
          <h3>Дежурства на лекарите на половин щат</h3>
          <p class="desc">
            Желано съотношение между дневни и нощни дежурства. Това е препоръка, а не правило: програмата я следва, когато е възможно. Лекар на половин щат дава дневни дежурства само в събота, неделя и на празник. При 0 : 0 препоръката е изключена.
          </p>
          <div class="field-row">
            <label>
              Дневни <NumberField value={mix.day} min={0} max={20} integer label="Дневни дежурства" onChange={(v) => set({ halfMix: { ...mix, day: v } }, 'half-mix-day')} />
            </label>
            <span>:</span>
            <label>
              <NumberField value={mix.night} min={0} max={20} integer label="Нощни дежурства" onChange={(v) => set({ halfMix: { ...mix, night: v } }, 'half-mix-night')} /> нощни
            </label>
            {(mix.day !== DEFAULT_HALF_MIX.day || mix.night !== DEFAULT_HALF_MIX.night) && (
              <button class="linkish" onClick={() => set({ halfMix: { ...DEFAULT_HALF_MIX } })}>
                върни {DEFAULT_HALF_MIX.day} : {DEFAULT_HALF_MIX.night}
              </button>
            )}
          </div>
        </div>

        <div class="card">
          <h3>Резервно копие</h3>
          <p class="desc">
            Лекарите, отпуските и всички графици се записват автоматично на този компютър в <span class="path">{dataPath}</span>. Резервното копие е един файл, с който данните могат да се пренесат на друг компютър или да се възстановят.
          </p>
          <div class="field-row">
            <button class="btn" onClick={() => void backup()}>
              <Icon name="download" /> Запиши резервно копие…
            </button>
            <button class="btn" onClick={() => void pickRestore()}>
              <Icon name="restore" /> Възстанови от копие…
            </button>
            <span style={{ color: 'var(--text-3)' }}>Версия {version}</span>
          </div>
        </div>
      </div>

      {restoring && (
        <Modal
          title="Възстановяване от резервно копие"
          onClose={() => setRestoring(null)}
          actions={
            <>
              <button class="btn" onClick={() => setRestoring(null)}>
                Отказ
              </button>
              <button
                class="btn danger"
                onClick={() => {
                  store.reset(restoring);
                  setRestoring(null);
                  toast({ kind: 'ok', text: 'Данните са възстановени от резервното копие.' });
                }}
              >
                Замени данните
              </button>
            </>
          }
        >
          <p>
            Копието съдържа {restoring.doctors.length} {restoring.doctors.length === 1 ? 'лекар' : 'лекари'} и {Object.keys(restoring.months).length} {Object.keys(restoring.months).length === 1 ? 'месец' : 'месеца'} с графици.
          </p>
          <p>Всички сегашни данни в програмата ще бъдат заменени с тези от копието. Това действие не може да се отмени.</p>
        </Modal>
      )}
    </div>
  );
}

export function HelpPage() {
  return (
    <div class="page scroll">
      <div class="narrow settings help">
        <div class="card">
          <h3>Означения</h3>
          <div class="legend">
            {ALL_SLOTS.map((s) => (
              <span class="legend-item">
                <span class={`chip s-${s}`}>{SLOT_CODE[s]}</span>
                {SLOT_NAME[s]} {isOnCall(s) && s === 'ocd' ? '14:00–20:00 (II смяна) или 08:00–20:00 (дневно дежурство)' : slotTime(s)}
              </span>
            ))}
            <span class="legend-item">
              <span class="mark vac">О</span> Отпуск
            </span>
            <span class="legend-item">
              <span class="mark prot">•</span> Почивен ден към отпуск
            </span>
            <span class="legend-item">
              <span class="mark off">✕</span> Не може на тази дата
            </span>
            <span class="legend-item">
              <span class="pin-demo" /> Заключено назначение
            </span>
          </div>
        </div>

        <div class="card">
          <h3>Слотове</h3>
          <ul>
            <li>В работен ден: кабинет (08:00–14:00), клиника – I смяна (08:00–14:00), клиника – II смяна (14:00–20:00) и нощно дежурство (20:00–08:00).</li>
            <li>В събота, неделя и на празник: дневно дежурство (08:00–20:00) и нощно дежурство (20:00–08:00).</li>
            <li>Всеки слот се заема от точно един лекар.</li>
            <li>
              На I смяна може да има и <strong>втори лекар</strong> (I²): специализант или клиницист на пълен щат, който допълва часовете си. Това място не е задължително и може да остане празно.
            </li>
            <li>
              <strong>Разположение</strong> (Рд, Рн): лекарят е у дома, но може да бъде повикан по спешност. Дава се само когато II смяна, дневното или нощното дежурство е на специализант, и трае колкото него. Часовете на
              разположение не се броят към нормата.
            </li>
          </ul>
        </div>

        <div class="card">
          <h3>Правила, които програмата спазва</h3>
          <ol>
            <li>Няма поредни нощни дежурства.</li>
            <li>Между дневна смяна и нощно дежурство има поне 12 часа: в деня на нощното и на следващия ден лекарят няма дневна смяна.</li>
            <li>По време на отпуск не се дават смени и дежурства.</li>
            <li>Почивните дни (събота, неделя, празник), които граничат с отпуск, са свободни от дежурства.</li>
            <li>Дневните смени в клиниката се дават на клиницист на пълен щат за цялата седмица от понеделник до петък. В различните дни смяната може да е I, II или и двете.</li>
            <li>Кабинетът се заема от кабинетния лекар. Клиницист на пълен щат го поема само когато кабинетният лекар отсъства.</li>
            <li>Кабинетният лекар дава нощно дежурство само в събота.</li>
            <li>В работен ден клиницист на пълен щат може да даде и I, и II смяна в клиниката.</li>
            <li>В работен ден кабинетният лекар може да вземе кабинета и II смяна в клиниката.</li>
            <li>Лекар на половин щат в работни дни дава само нощни дежурства.</li>
            <li>Лекар на половин щат дава дневни и нощни дежурства в събота, неделя и на празник.</li>
            <li>
              На I смяна има най-много двама лекари. Вторият е специализант или клиницист на пълен щат с дублирана смяна. Дублираните смени се дават по отделни дни и не влизат в правило 5.
            </li>
            <li>
              Специализантът е на I смяна само като втори лекар, наред с клиницист, и не работи в кабинета. Когато дава II смяна, дневно или нощно дежурство, друг лекар е на разположение.
            </li>
            <li>На разположение е клиницист на пълен щат или кабинетният лекар – не лекар на половин щат и не специализант, и не по време на собствената си смяна.</li>
          </ol>
        </div>

        <div class="card">
          <h3>Препоръки, които се следват, когато е възможно</h3>
          <ul>
            <li>Смените се разпределят равномерно според щата: часовете, нощните дежурства, дневните дежурства, дежурствата в почивни дни и седмиците в клиниката. Никой клиницист не бива да остава само с нощни дежурства.</li>
            <li>Един лекар не дава дневно дежурство в два поредни почивни дни.</li>
            <li>При лекарите на половин щат дневните към нощните дежурства са около 2 : 5 (променя се от „Настройки“).</li>
            <li>Няма пет поредни дни по 12 часа – цяла седмица „кабинет + II смяна“ или „I + II смяна“.</li>
            <li>
              Лекар, който е на разположение, не е на смяна веднага след това: на следващата сутрин (кабинет, I смяна или дневно дежурство) или на нощно дежурство същата вечер – за да не бъде повикан и после пак да е на работа.
            </li>
            <li>Клиницист на пълен щат, който не покрива нормата си с редовните смени и дежурства, получава дублирани I смени – колкото му трябват до нормата.</li>
            <li>Специализантите работят предимно I смяна. Други смени и дежурства получават само доколкото им трябват до нормата, а разположенията се разпределят поравно между лекарите, които могат да ги поемат.</li>
          </ul>
          <p style={{ marginTop: '8px' }}>Препоръките не са правила: когато не могат да се спазят, графикът пак е валиден, а случаят се показва в списъка „За преглед“ с етикет „Препоръка“.</p>
        </div>

        <div class="card">
          <h3>Уточнения</h3>
          <ul>
            <li>Официалните празници се третират като неделя. Ден може да се отбележи като почивен или работен с щракване върху него в заглавния ред на графика.</li>
            <li>Нощно дежурство вечерта преди отпуск или преди уикенд, граничещ с отпуск, е позволено.</li>
            <li>Кабинетният лекар може да дава дневно дежурство и в събота, и в неделя.</li>
            <li>Клиницист поема кабинета, когато кабинетният лекар е в отпуск или е отбелязан с „не може“ за деня, както и когато изобщо няма кабинетен лекар. Заместникът може да вземе и II смяна същия ден, но не и I смяна (те са по едно и също време).</li>
            <li>Събота или неделя, отбелязана като работен ден, не влиза в седмицата по правило 5, но смените ѝ в клиниката се дават само на клиницистите от същата седмица.</li>
            <li>Седмица, разделена между два месеца, се смята за една: клиницистът, започнал я в единия месец, я довършва в другия, ако графикът на съседния месец е в програмата. Ако не може да я довърши (например излиза в отпуск), програмата намира възможно най-малко заместници и го показва като отклонение от правило 5.</li>
            <li>Клиницист, който отсъства дори един работен ден от седмицата, не получава дневни смени в клиниката през нея. Ако няма нито един клиницист на пълен щат, който е на работа през всички работни дни на седмицата, програмата разделя седмицата между възможно най-малко клиницисти и го показва като отклонение от правило 5.</li>
            <li>Часовете на нощното дежурство се броят към деня, в който започва.</li>
            <li>
              Дублираната I смяна не задължава клинициста за цялата седмица, но се брои за присъствие в клиниката: клиницист, който държи седмицата, може в някой неин ден да е втори лекар на I смяна (например когато II смяна е
              дадена на специализант).
            </li>
            <li>Специализантът може да даде I и II смяна в един ден, както клиницист на пълен щат. За него важат и правила 1–4.</li>
            <li>
              На I смяна има едно място за втори лекар. Когато специализантите са повече от един, те си го делят и получават повече дежурства с разположение; ако това не е желано, намалете нормата им за месеца.
            </li>
            <li>На разположение може да е и лекар, който същия ден е бил на работа по друго време, например сутринта в кабинета.</li>
            <li>Нормата е цел, а не граница. Ако часовете за покриване са повече или по-малко от сбора на нормите, разликата се разпределя пропорционално на щата.</li>
            <li>Освен часовете програмата изравнява броя на нощните дежурства и на дежурствата в почивни дни между лекарите от един и същ вид.</li>
            <li>Ако няма лекар, който да поеме даден слот, без да се наруши правило, слотът остава незапълнен и се показва в червено.</li>
          </ul>
        </div>

        <div class="card">
          <h3>Ръчни промени</h3>
          <ul>
            <li>Натиснете „Редактирай“ над таблицата. След това щракнете върху клетка, за да дадете или махнете смяна, да отбележите отпуск или ден, в който лекарят не може. В изглед „По дни“ лекарят за всеки слот се избира от списък.</li>
            <li>Ръчно зададените смени се заключват (черно ъгълче) и се запазват при „Генерирай отново“. Така може да нагласите част от графика и да оставите програмата да довърши останалото.</li>
            <li>Ръчна промяна, която нарушава правило, се допуска, но се показва в списъка „За преглед“ под таблицата.</li>
            <li>Отпуските и дните, в които лекарят не може да е на работа, се въвеждат и от „Лекари“ – с бутоните „Отпуск“ и „Не може“.</li>
          </ul>
        </div>

        <div class="card">
          <h3>Варианти</h3>
          <ul>
            <li>„Нов вариант“ генерира още един график за месеца и запазва сегашния. Вариантите се сменят с щракване върху името им.</li>
            <li>Избраният вариант е този, който се показва, редактира, изнася в Excel и се продължава от съседните месеци. „Остави само избрания“ изтрива останалите.</li>
            <li>„Генерирай отново“ заменя само избрания вариант.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
