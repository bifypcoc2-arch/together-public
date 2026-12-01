import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StatusBar, Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, useColorScheme, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Store from 'expo-secure-store';
import { BlurView } from 'expo-blur';

import { API, ApiError, Dashboard, History, Me, Tokens, accessToken, forget, keep, publicRequest, request, restore } from './api';
import { applyCollection, stopLocal } from './collect';
import { Language, Message, Translate, duration, languages, systemLanguage, time, translate } from './i18n';
import Maps from './Maps';
import Profile, { PreferencePatch, Run, ThemeMode } from './Profile';
import { Button, Card, Icon, IconButton, IconName, Input, Label, Skeleton, Theme, dark, light, styles, tap, useColors } from './ui';
import { ActivityCard, Analytics, DeviceCard, Feed, Header, LocationDetails, MapCard, Range, Segments } from './views';

const NativeSocket = WebSocket as unknown as new (url:string, protocols?:string[], options?:{headers:Record<string,string>}) => WebSocket;
const tabs = [
  {id:'home',icon:'heart-outline',fill:'heart'},
  {id:'map',icon:'map-outline',fill:'map'},
  {id:'activity',icon:'pulse-outline',fill:'pulse'},
  {id:'history',icon:'time-outline',fill:'time'},
  {id:'profile',icon:'person-circle-outline',fill:'person-circle'},
] as const satisfies readonly {id:Message;icon:IconName;fill:IconName}[];
type Tab = typeof tabs[number]['id'];
type Period = 1 | 7 | 30 | 'dates';

function periodRange(period:1|7|30):Range {
  const end = new Date();
  const start = new Date(end);
  start.setHours(0,0,0,0);
  start.setDate(start.getDate()-period+1);
  return {start,end};
}

function dateInput(input:string):Date|null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const [year, month, day] = input.split('-').map(Number) as [number,number,number];
  const value = new Date(year,month-1,day);
  return value.getFullYear() === year && value.getMonth() === month-1 && value.getDate() === day ? value : null;
}

function Login({t,run,complete}: {t:Translate;run:Run;complete:()=>Promise<void>}) {
  const [email,setEmail] = useState('');
  const [code,setCode] = useState('');
  const [sent,setSent] = useState(false);
  return <>
    <Card glow style={{padding:24}}>
      <Icon name="heart" size={38}/>
      <Label variant="hero">Together</Label>
      <Label variant="muted">{t('privatePair')}</Label>
    </Card>
    <Card>
      <Label variant="section">{t('signIn')}</Label>
      {!sent ? <>
        <Input autoCapitalize="none" inputMode="email" autoComplete="email" textContentType="emailAddress"
          placeholder={t('email')} value={email} onChangeText={setEmail}/>
        <Button label={t('getCode')} disabled={!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())} onPress={() => run(async () => {
          await publicRequest('/auth/code',{email:email.trim()});setSent(true);
        })}/>
      </> : <>
        <Label variant="muted">{t('mailSent')} · {email}</Label>
        <Input placeholder={t('code')} value={code} onChangeText={x=>setCode(x.replace(/[^0-9]/g,''))}
          textContentType="oneTimeCode" keyboardType="number-pad" maxLength={6}/>
        <Button label={t('signIn')} disabled={code.length !== 6} onPress={() => run(async () => {
          await keep(await publicRequest<Tokens>('/auth/verify',{email:email.trim(),code}));await complete();
        })}/>
        <Button label={t('resend')} quiet onPress={() => {setSent(false);setCode('');}}/>
      </>}
    </Card>
  </>;
}

function AppContents({lang,theme,setTheme,setLanguage}:{
  lang:Language;theme:ThemeMode;setTheme:(mode:ThemeMode)=>void;setLanguage:(lang:Language)=>void;
}) {
  const c = useColors(), t = translate(lang);
  const [me,setMe] = useState<Me|null>();
  const [tab,setTab] = useState<Tab>('home');
  const [deep,setDeep] = useState('');
  const [data,setData] = useState<Dashboard|null>();
  const [history,setHistory] = useState<History|null>();
  const [address,setAddress] = useState<{point:string;address:string|null}|null>(null);
  const [period,setPeriod] = useState<Period>(7);
  const [range,setRange] = useState(() => periodRange(7));
  const [from,setFrom] = useState('');
  const [to,setTo] = useState('');
  const [error,setError] = useState<Message>();
  const [busy,setBusy] = useState(false);
  const [active,setActive] = useState(AppState.currentState !== 'background');
  const [clock,setClock] = useState(Date.now);
  const action = useRef(false);
  const revision = useRef(0);
  const state = useRef({tab,range,period});
  state.current = {tab,range,period};
  const socketRun = useRef(false);
  const addressKey = useRef<string|null>(null);

  const clearPrivate = useCallback(() => {
    revision.current++;
    setData(undefined);setHistory(undefined);setAddress(null);addressKey.current=null;
  }, []);

  const report = (cause:unknown) => {
    const reasons: Message[] = ['config','network','invalid_code','invalid_invite','rate_limit','location_permission','ios_only','permission','push_unavailable'];
    const reason = cause instanceof ApiError ? cause.reason as Message : 'error';
    setError(reasons.includes(reason) ? reason : 'error');
  };

  const reload = useCallback(async () => {
    const current = ++revision.current;
    try {
      const account = await request<Me>('/me');
      if (current !== revision.current) return;
      setMe(account);
      setClock(Date.now());
      if (!account.paired && account.role === 'partner') {
        setData(null);setHistory(null);setAddress(null);addressKey.current=null;
        return;
      }
      const view = account.role === 'owner' ? 'self' : 'partner';
      const selected = state.current.tab;
      const limits = selected === 'map' ? periodRange(7) :
        state.current.period === 'dates' ? state.current.range : periodRange(state.current.period);
      const dashboard = await request<Dashboard>('/data/dashboard?view='+view);
      if (current !== revision.current) return;
      setData(dashboard);
      if (account.paired && (selected === 'history' || selected === 'activity' || selected === 'map')) {
        const dates = '&start='+encodeURIComponent(limits.start.toISOString())+'&end='+encodeURIComponent(limits.end.toISOString());
        const timeline = await request<History>('/data/history?view='+view+dates);
        if (current !== revision.current) return;
        setHistory(timeline);
      }
      const point = dashboard.latest.location;
      if (point && (selected === 'home' || selected === 'map') && point.id !== addressKey.current) {
        addressKey.current = point.id;
        void request<{address:string|null;point:string}>('/data/address?view='+view).then(result => {
          if (addressKey.current === point.id && result.point === point.id) setAddress(result);
        }).catch(() => { if (addressKey.current === point.id) addressKey.current=null; });
      }
      if (!point) {setAddress(null);addressKey.current=null;}
    } catch (cause) {
      if (current !== revision.current) return;
      setData(null);setHistory(null);setAddress(null);addressKey.current=null;
      if (cause instanceof ApiError && cause.status === 401) {
        await forget();await stopLocal(true).catch(() => undefined);setMe(null);
      } else {
        setError(cause instanceof ApiError && cause.reason === 'config' ? 'config' : 'network');
      }
    }
  }, []);

  const run:Run = actionFn => {
    if (action.current) return;
    action.current=true;setBusy(true);setError(undefined);
    void actionFn().catch(report).finally(() => {action.current=false;setBusy(false);});
  };

  useEffect(() => {
    void restore().then(existing => existing ? reload() : setMe(null)).catch(report);
    const sub = AppState.addEventListener('change',value => {
      const front = value === 'active';
      setActive(front);
      if (!front) clearPrivate();
    });
    const readLink = ({url}:{url:string}) => {
      const match = /^together:\/\/join\?code=([A-Z0-9]{10})$/.exec(url);
      if (match?.[1]) {setDeep(match[1]);setTab('profile');}
    };
    void Linking.getInitialURL().then(url => {if (url) readLink({url});}).catch(() => undefined);
    const links = Linking.addEventListener('url',readLink);
    return () => {sub.remove();links.remove();};
  }, [reload,clearPrivate]);

  useEffect(() => {
    if (!active || me === null || (me === undefined && !API)) return;
    let closed = false;
    let ws:WebSocket|undefined;
    let attempt:ReturnType<typeof setTimeout>;
    let last = 0;
    async function refreshLive() {
      if (socketRun.current || Date.now()-last < 2000) return;
      socketRun.current = true;
      last = Date.now();
      try { await reload(); } finally {socketRun.current=false;}
    }
    async function connect() {
      if (closed) return;
      try {
        const token = await accessToken();
        if (closed) return;
        ws = new NativeSocket(API.replace(/^https:/,'wss:')+'/socket',undefined,{
          headers:{Authorization:'Bearer '+token},
        });
        ws.onmessage = () => {void refreshLive();};
        ws.onclose = () => {if (!closed) attempt=setTimeout(connect,5000);};
        ws.onerror = () => ws?.close();
      } catch {
        if (!closed) attempt=setTimeout(connect,10000);
      }
    }
    void refreshLive();
    if (me) void connect();
    const fallback=setInterval(() => {if (!ws || ws.readyState !== WebSocket.OPEN) void refreshLive();},12000);
    return () => {closed=true;ws?.close();clearTimeout(attempt);clearInterval(fallback);};
  }, [active,me?.id,reload]);

  useEffect(() => {
    setHistory(undefined);
    if (me?.id && active && tab !== 'profile') void reload();
  },[tab,range,reload,active,me?.id]);

  const ownerFlags = me?.role === 'owner'
    ? [me.paired,me.settings.paused,me.settings.share.location,me.settings.share.device].join(',')
    : '';
  useEffect(() => {
    if (active && me?.role === 'owner') void applyCollection(me).catch(() => undefined);
  },[active,ownerFlags]);

  const change = (patch:PreferencePatch, askLocation=false) => run(async () => {
    await request('/me','PATCH',patch);
    if (patch.paused || patch.share) clearPrivate();
    await reload();
    if (askLocation) {
      const updated = await request<Me>('/me');
      await applyCollection(updated,true);
      await reload();
    }
  });
  const signOut = (mode:'one'|'all'|'delete') => run(async () => {
    if (mode === 'delete') await request('/me','DELETE');
    else await request(mode === 'all' ? '/auth/logout-all' : '/auth/logout','POST');
    await forget();
    await stopLocal(true).catch(() => undefined);
    clearPrivate();setMe(null);setTab('home');setDeep('');
  });
  const unlink = () => run(async () => {
    await request('/pair','DELETE');
    clearPrivate();await stopLocal(true).catch(() => undefined);await reload();
  });

  const periodControl = <>
    <Segments items={[{value:1,label:t('day')},{value:7,label:t('week')},{value:30,label:t('month')},{value:'dates',label:t('dates')}]} value={period}
      select={value => {
        setPeriod(value);
        if (value !== 'dates') setRange(periodRange(value));
      }}/>
    {period === 'dates' && <Card>
      <Input value={from} onChangeText={setFrom} placeholder={t('from')} keyboardType="numbers-and-punctuation" maxLength={10}/>
      <Input value={to} onChangeText={setTo} placeholder={t('to')} keyboardType="numbers-and-punctuation" maxLength={10}/>
      <Button label={t('filter')} quiet onPress={() => {
        const start = dateInput(from), end=dateInput(to);
        if (!start || !end) {setError('rangeError');return;}
        end.setDate(end.getDate()+1);
        if (end <= start || +end - +start > 31*86400000) {setError('rangeError');return;}
        setError(undefined);setRange({start,end});
      }}/>
    </Card>}
  </>;

  const point = data?.latest.location;
  const knownAddress = point && address?.point === point.id ? address.address : null;
  const darkMode = c === dark;
  const connectCard = <Card glow><Label variant="section">{t('link')}</Label>
    <Button label={t('profile')} icon="person-circle-outline" onPress={() => setTab('profile')}/></Card>;

  return <SafeAreaView style={{flex:1,backgroundColor:c.bg}}>
    <StatusBar barStyle={darkMode ? 'light-content' : 'dark-content'}/>
    {me && <View style={[a.top,{backgroundColor:c.bg}]}>
      <View style={[styles.row,{gap:8,flex:1}]}>
        <Icon name="heart" size={24}/>
        <Label variant="title">{tab === 'home' ? 'Together' : t(tab)}</Label>
      </View>
      <IconButton name="refresh-outline" label={t('refresh')} onPress={() => run(reload)}/>
    </View>}
    <ScrollView key={tab} contentContainerStyle={[a.scroll,!me && a.welcome]}
      refreshControl={me ? <RefreshControl refreshing={busy} onRefresh={() => run(reload)} tintColor={c.pink}/> : undefined}
      keyboardShouldPersistTaps="handled">
      {error && <Card style={{borderColor:c.pink}}><View style={styles.between}>
        <Label style={{flex:1}}>{t(error)}</Label>
        <IconButton name="close" label={t('close')} onPress={() => setError(undefined)}/>
      </View>
      {me === undefined && <Button label={t('refresh')} quiet onPress={() => run(reload)}/>}</Card>}
      {me === undefined && <Skeleton/>}
      {me === null && <Login t={t} run={run} complete={reload}/>}
      {me && (tab === 'profile' ? <Profile key={me.id} {...{me,t,lang,theme,setLanguage,setTheme,run,unlink}}
        change={change} refresh={reload} deepCode={deep} logOut={signOut}/> :
        !me.paired && tab !== 'home' ? connectCard :
        data === undefined ? <Skeleton/> : !data ? (me.paired ? <Card><Label variant="muted">{t('noData')}</Label></Card> : connectCard) :
        tab === 'home' ? <>
          <Header data={data} now={clock} lang={lang} t={t}/>
          {!me.paired && connectCard}
          <ActivityCard data={data} lang={lang} t={t}/>
          {point && <><MapCard point={point} t={t}/><LocationDetails point={point} address={knownAddress} t={t} lang={lang}/></>}
          <DeviceCard data={data} lang={lang} t={t}/>
          <Feed events={data.feed} lang={lang} t={t}/>
        </> : tab === 'map' ? <Maps data={data} history={history ?? null} address={knownAddress}
          owner={me.role === 'owner' && Platform.OS === 'ios'} lang={lang} t={t} run={run}/> : <>
          {tab === 'activity' && <ActivityCard data={data} lang={lang} t={t}/>}
          {periodControl}
          {history === undefined ? <Skeleton/> : history && <>
            <Analytics data={history} range={period === 'dates' ? range : periodRange(period)} t={t} lang={lang}/>
            <Card><Label variant="section">{t('sessions')}</Label>
              {!history.sessions.length && <Label variant="muted">{t('noHistory')}</Label>}
              {history.sessions.slice(0,60).map((item,i) => <View style={styles.between} key={`${item.app}-${item.start}-${i}`}>
                <View style={{flex:1}}><Label>{item.app}</Label><Label variant="muted">{time(item.start,lang)}</Label></View>
                <Label variant="muted">{item.estimated_end && item.seconds !== null ? '≈ ' : ''}{duration(item.seconds,t)}</Label>
              </View>)}
            </Card>
            {tab === 'history' && history.locations.length > 0 && <>
              <Label variant="section">{t('movements')}</Label>
              <MapCard route={history.locations} t={t}/>
            </>}
            {tab === 'history' && <Feed events={history.activity.slice(0,100)} lang={lang} t={t} title={t('activity')}/>}
            {history.truncated && <Label variant="muted">{t('truncated')}</Label>}
          </>}
        </>)}
    </ScrollView>
    {me && <View style={[a.navOuter,{borderColor:c.line,backgroundColor:c.card}]}>
      <BlurView intensity={24} tint={darkMode ? 'dark' : 'light'} style={a.nav}>
        {tabs.map(item => <Pressable key={item.id} accessibilityRole="tab" accessibilityState={{selected:tab === item.id}}
          android_ripple={{color:c.glow}} onPress={() => {
            tap();setError(undefined);if (tab !== item.id) setTab(item.id);
          }} style={[a.tab,tab === item.id && {backgroundColor:c.glow}]}>
          <Icon name={tab === item.id ? item.fill : item.icon} color={tab === item.id ? c.pink : c.subtle} size={22}/>
          <Label variant="muted" style={{fontSize:10,lineHeight:14,color:tab === item.id ? c.pink : c.subtle,textAlign:'center'}}>{t(item.id)}</Label>
        </Pressable>)}
      </BlurView>
    </View>}
  </SafeAreaView>;
}

export default function App() {
  const [theme,setMode] = useState<ThemeMode>('system');
  const [lang,setLang] = useState<Language>(systemLanguage);
  const colorScheme = useColorScheme();
  useEffect(() => {
    void Store.getItemAsync('together.theme').then(mode => {
      if (mode === 'dark' || mode === 'light' || mode === 'system') setMode(mode);
    }).catch(() => undefined);
    void Store.getItemAsync('together.locale').then(locale => {
      const value=languages.find(item=>item===locale);
      if (value) setLang(value);
    }).catch(() => undefined);
  },[]);
  const setTheme=(value:ThemeMode) => {setMode(value);void Store.setItemAsync('together.theme',value).catch(() => undefined);};
  const setLanguage=(value:Language) => {setLang(value);void Store.setItemAsync('together.locale',value).catch(() => undefined);};
  const colors = (theme === 'system' ? colorScheme === 'light' : theme === 'light') ? light : dark;
  return <SafeAreaProvider><Theme.Provider value={colors}><AppContents {...{lang,theme,setTheme,setLanguage}}/></Theme.Provider></SafeAreaProvider>;
}

const a = StyleSheet.create({
  top:{paddingHorizontal:18,paddingVertical:8,flexDirection:'row',alignItems:'center',gap:12},
  scroll:{paddingHorizontal:16,paddingTop:10,paddingBottom:24,gap:13,width:'100%',maxWidth:760,alignSelf:'center'},
  welcome:{paddingTop:38, maxWidth:480},
  navOuter:{marginHorizontal:10,marginBottom:3,borderWidth:1,borderRadius:22,overflow:'hidden'},
  nav:{flexDirection:'row',alignItems:'stretch',padding:4,gap:3},
  tab:{flex:1,minHeight:52,justifyContent:'center',alignItems:'center',gap:3,borderRadius:15,paddingHorizontal:1},
});
