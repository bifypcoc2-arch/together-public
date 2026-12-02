import React, { useEffect, useState } from 'react';
import { Alert as Dialog, Linking, Platform, Share, Switch, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Notifications from 'expo-notifications';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import QRCode from 'react-native-qrcode-svg';

import { Alert, ApiError, Category, Invite, Me, Observation, request } from './api';
import { locationMode, sample, setupDevice } from './collect';
import { Language, Message, Translate, languages, time } from './i18n';
import { Button, Card, Icon, Input, Label, styles, useColors } from './ui';
import { Segments } from './views';

export type ThemeMode = 'system' | 'light' | 'dark';
export type Run = (action: () => Promise<void>) => void;
export type PreferencePatch = {
  retention?: number; name?: string; paused?: boolean; open_alerts?: boolean;
  share?: Partial<Record<Category, boolean>>; alerts?: Partial<Record<Alert, boolean>>;
};

export function Pairing({me, deepCode, t, lang, run, refresh}: {
  me:Me; deepCode:string; t:Translate; lang:Language; run:Run; refresh:()=>Promise<void>;
}) {
  const [invite,setInvite] = useState<Invite>();
  const [code,setCode] = useState(deepCode);
  const [copied,setCopied] = useState(false);
  useEffect(() => { if (deepCode) setCode(deepCode); },[deepCode]);
  return <Card glow>
    <Label variant="section">{t('link')}</Label>
    {me.role === 'owner' ? <>
      {invite && <>
        <Label variant="muted">{t('inviteHelp')}</Label>
        <View style={{alignSelf:'center',backgroundColor:'#fff',padding:12,borderRadius:14}}>
          <QRCode value={invite.url} size={160} />
        </View>
        <Label style={{alignSelf:'center',fontWeight:'800',letterSpacing:2}}>{invite.code}</Label>
        <Label variant="muted" style={{alignSelf:'center'}}>{t('expires')} · {time(invite.expires,lang)}</Label>
        <Button label={t(copied ? 'copied':'copy')} icon="copy-outline" quiet
          onPress={() => run(async () => { await Clipboard.setStringAsync(invite.code);setCopied(true); })}/>
      </>}
      <Button label={t('invite')} icon="qr-code-outline"
        onPress={() => run(async () => {setInvite(await request<Invite>('/pair/invite','POST'));setCopied(false);})}/>
    </> : <>
      <Input value={code} onChangeText={value => setCode(value.replace(/[^A-Z0-9]/gi,'').toUpperCase())}
        placeholder={t('inviteCode')} autoCapitalize="characters" maxLength={10}/>
      <Button label={t('join')} icon="link-outline" disabled={code.length !== 10}
        onPress={() => run(async () => {
          await request('/pair/accept','POST',{code});
          await refresh();
        })}/>
    </>}
  </Card>;
}

function Toggle({title,value,change}: {title:string; value:boolean; change:(value:boolean)=>void}) {
  const c = useColors();
  return <View style={styles.between}>
    <Label style={{flex:1}}>{title}</Label>
    <Switch accessibilityLabel={title} value={value} onValueChange={change}
      trackColor={{false:c.line,true:c.button}} ios_backgroundColor={c.line}/>
  </View>;
}

function ShortcutGuide({run,t,lang}: {run:Run;t:Translate;lang:Language}) {
  const [step,setStep] = useState(1);
  const [registered,setRegistered] = useState(false);
  const [received,setReceived] = useState<string|null>();
  const key = step === 1 ? 'shortcut1' : step === 2 ? 'shortcut2' : 'shortcut3';
  return <Card>
    <View style={styles.row}><Icon name="flash-outline"/><Label variant="section">{t('shortcuts')}</Label></View>
    <Segments items={[{value:1,label:'1'},{value:2,label:'2'},{value:3,label:'3'}]} value={step} select={setStep}/>
    <Label>{t(key)}</Label>
    {step === 1 && <>
      <Button label={t(registered ? 'registered' : 'shortcutSetup')} icon="phone-portrait-outline" quiet
        onPress={() => run(async () => { await setupDevice();setRegistered(true); })}/>
      <Button label={t('test')} onPress={() => run(async () => {
        setReceived((await request<{received:string|null}>('/device/test')).received);
      })} icon="checkmark-circle-outline" quiet/>
      {received !== undefined && <Label variant="muted">{received ? `${t('testSuccess')} · ${time(received,lang)}` : t('testWaiting')}</Label>}
    </>}
    <Button label={t('shortcutOpen')} onPress={() => run(async () => {await Linking.openURL('shortcuts://');})} icon="arrow-up-right-box-outline"/>
  </Card>;
}

const notices: Record<Alert,Message> = {
  zone_enter:'zone_enter',zone_exit:'zone_exit',battery:'lowBattery',paused:'paused',stale:'stale',
  status:'status',app_opened:'app_opened',
};

async function registerPush(lang:Language) {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('together',{
      name:'Together',importance:Notifications.AndroidImportance.DEFAULT,
    });
  }
  if (!(await Notifications.requestPermissionsAsync()).granted) throw new ApiError(403,'permission');
  const native = await Notifications.getDevicePushTokenAsync();
  if (typeof native.data !== 'string' || (Platform.OS !== 'ios' && Platform.OS !== 'android')) {
    throw new ApiError(422,'request_failed');
  }
  await request('/device/push','PUT',{platform:Platform.OS, token:native.data, locale:lang});
}

interface Props {
  me: Me; t: Translate; lang: Language; theme: ThemeMode;
  setLanguage:(lang:Language)=>void; setTheme:(theme:ThemeMode)=>void;
  run: Run; change:(patch:PreferencePatch, askLocation?:boolean)=>void; refresh:()=>Promise<void>;
  deepCode:string; unlink:()=>void; logOut:(mode:'one'|'all'|'delete')=>void;
}

export default function Profile({me,t,lang,theme,setLanguage,setTheme,run,change,refresh,deepCode,unlink,logOut}:Props) {
  const [name,setName] = useState(me.name);
  const [retention,setRetention] = useState(String(me.settings.retention));
  const [status,setStatus] = useState('');
  const [mode,setMode] = useState<'off'|'foreground'|'background'>('off');
  const [log,setLog] = useState<{path:string;created:string}[]>();
  const [pushed,setPushed] = useState(false);
  const owner = me.role === 'owner';
  const ownerPhone = owner && Platform.OS === 'ios';
  useEffect(() => {
    if (ownerPhone) void locationMode().then(setMode).catch(() => undefined);
  },[ownerPhone, me.settings.share.location]);
  const validRetention = /^\d{1,2}$/.test(retention) && Number(retention) > 0 && Number(retention) <= 90;
  const confirm = (title: Message, description: Message, action: () => void) => Dialog.alert(t(title),t(description),[
    {text:t('cancel'),style:'cancel'},{text:t(title),style:'destructive',onPress:action},
  ]);
  return <>
    <Card glow>
      <View style={styles.row}><Icon name="person-circle-outline" size={37}/>
        <View style={{flex:1}}>
          <Label variant="title">{me.name}</Label>
          <Label variant="muted">{me.username ? `${t('username')} · ${me.username}` : me.email}</Label>
        </View>
      </View>
      <Label variant="muted">{t(me.paired ? 'paired' : 'unpaired')}</Label>
      <Input placeholder={t('name')} value={name} onChangeText={setName} maxLength={40}/>
      <Input placeholder={t('retention')} value={retention} onChangeText={setRetention} keyboardType="number-pad" maxLength={2}/>
      <Label variant="muted">{t('retention')}</Label>
      <Button label={t('save')} quiet disabled={!name.trim() || !validRetention}
        onPress={() => change({name:name.trim(),retention:Number(retention)})}/>
    </Card>
    {!me.paired && <Pairing me={me} deepCode={deepCode} t={t} lang={lang} run={run} refresh={refresh}/>}
    {owner && me.paired && <Card>
      <Label variant="section">{t('share')}</Label>
      <Label variant="muted">{t(ownerPhone ? 'shareHelp' : 'iphoneOnly')}</Label>
      {ownerPhone && (['activity','location','device','status'] as const).map(category =>
        <Toggle key={category} title={t(category)} value={me.settings.share[category]}
          change={value => change({share:{[category]:value}}, category === 'location' && value)}/>)}
      {ownerPhone && me.settings.share.activity && <Toggle title={t('open_alerts')} value={me.settings.open_alerts}
        change={open_alerts=>change({open_alerts})}/>}
      {ownerPhone && me.settings.share.location && <>
        <Label variant="muted">{t('locPermission')} · {t(mode)}</Label>
        <Button label={t('locSettings')} quiet onPress={() => run(async () => {await Linking.openSettings();})}/>
      </>}
      {(ownerPhone || !me.settings.paused) && <Button
        label={t(me.settings.paused ? 'resume' : 'pause')} icon={me.settings.paused ? 'play-outline' : 'pause-outline'}
        onPress={() => change({paused:!me.settings.paused})}/>}
      {ownerPhone && !me.settings.paused && (me.settings.share.location || me.settings.share.device) &&
        <Button label={t('sample')} quiet onPress={() => run(async () => { await sample(); await refresh(); })}/>}
    </Card>}
    {ownerPhone && me.paired && <ShortcutGuide t={t} lang={lang} run={run}/>}
    {ownerPhone && me.paired && !me.settings.paused && me.settings.share.status && <Card>
      <Label variant="section">{t('status')}</Label>
      <Input placeholder={t('statusInput')} value={status} onChangeText={setStatus} maxLength={140}/>
      <Button label={t('post')} disabled={!status.trim()} onPress={() => run(async () => {
        await request('/me/status','POST',{text:status});setStatus('');await refresh();
      })}/>
    </Card>}
    {!owner && me.paired && <Card>
      <Label variant="section">{t('notifications')}</Label>
      <Button label={t(pushed ? 'pushReady' : 'enablePush')} icon="notifications-outline" quiet onPress={() =>
        run(async () => {await registerPush(lang);setPushed(true);})}/>
      {(Object.keys(notices) as Alert[]).map(kind => <Toggle key={kind} title={t(notices[kind])}
        value={me.settings.alerts[kind]} change={value => change({alerts:{[kind]:value}})}/>)}
    </Card>}
    <Card>
      <Label variant="section">{t('language')}</Label>
      <Segments items={languages.map((value,i)=>({value,label:['English','Русский','Українська','Polski'][i] ?? value}))}
        value={lang} select={setLanguage}/>
      <Label variant="section">{t('theme')}</Label>
      <Segments items={(['system','light','dark'] as const).map(value=>({value,label:t(value)}))} value={theme} select={setTheme}/>
    </Card>
    <Card>
      <Label variant="section">{t('profile')}</Label>
      <Button label={t('export')} quiet icon="download-outline" onPress={() => run(async () => {
        const data = await request<{observations:Observation[]}>('/me/export');
        const text = JSON.stringify(data,null,2);
        if (!await Sharing.isAvailableAsync()) { await Share.share({message:text}); return; }
        const file = new File(Paths.cache,`together-export-${Date.now()}.json`);
        file.create();
        try { file.write(text); await Sharing.shareAsync(file.uri,{mimeType:'application/json',UTI:'public.json'}); }
        finally { file.delete(); }
      })}/>
      {owner && <Button label={t(log ? 'close' : 'accessLog')} quiet icon="time-outline" onPress={() =>
        log ? setLog(undefined) : run(async () => {setLog(await request('/me/audit'));})}/>}
      {log && (log.length ? log.map((row,i) => <Label key={i} variant="muted">
        {t(row.path === 'address' ? 'location' : row.path === 'history' ? 'history' : 'home')} · {time(row.created,lang)}
      </Label>) : <Label variant="muted">{t('noHistory')}</Label>)}
      {me.paired && <Button label={t('unlink')} quiet danger icon="unlink-outline"
        onPress={() => confirm('unlink','confirmUnlink',unlink)}/>}
      <Button label={t('logout')} quiet icon="log-out-outline" onPress={() => logOut('one')}/>
      <Button label={t('logoutAll')} quiet icon="exit-outline" onPress={() => logOut('all')}/>
      <Button label={t('delete')} quiet danger icon="trash-outline"
        onPress={() => confirm('delete','confirmDelete',() => logOut('delete'))}/>
    </Card>
  </>;
}
