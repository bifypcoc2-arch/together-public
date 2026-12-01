import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Camera, CameraRef, GeoJSONSource, Layer, LngLat, Map } from '@maplibre/maplibre-react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { Activity, Dashboard, History, MAP_STYLE, Point } from './api';
import { Language, Translate, duration, time } from './i18n';
import { Card, Icon, IconButton, IconName, Label, styles, tap, useColors } from './ui';

export function Segments<T extends string | number>({items, value, select}: {
  items: readonly {value:T; label:string}[]; value: T; select: (value: T) => void;
}) {
  const c = useColors();
  return <View style={[v.segments,{backgroundColor:c.card,borderColor:c.line}]}>
    {items.map(item => <Pressable key={item.value} onPress={() => {tap(); select(item.value);}}
      accessibilityRole="button" accessibilityState={{selected:item.value === value}}
      style={[v.segment,item.value === value && {backgroundColor:c.elevated}]}>
      <Label variant="muted" style={item.value === value ? {color:c.pink,fontWeight:'800'} : {}}>{item.label}</Label>
    </Pressable>)}
  </View>;
}

const coord = (point: Point): LngLat => [point.longitude, point.latitude];

export function MapCard({point, route = [], t, height = 220, select}: {
  point?: Point | null; route?: Point[]; t: Translate; height?: number; select?: (coordinate: LngLat) => void;
}) {
  const c = useColors();
  const camera = useRef<CameraRef>(null);
  const [failed, setFailed] = useState(false);
  const [revision, retry] = useState(0);
  const [pin, setPin] = useState<LngLat>();
  const last = point ?? route[0];
  const coordinate = pin ?? (last ? coord(last) : null);
  const path = [...route].reverse().map(coord);
  useEffect(() => { if (!select) setPin(undefined); }, [select]);
  const canMap = /^https:\/\//.test(MAP_STYLE);
  if (!canMap || (!last && !select && !route.length)) {
    return <Card style={{minHeight:102}}><View style={styles.row}><Icon name="map-outline"/>
      <Label variant="muted">{t(canMap ? 'noData' : 'mapConfig')}</Label></View></Card>;
  }
  return <View style={[v.map,{height,borderColor:c.line,backgroundColor:c.card}]}>
    <Map key={revision} mapStyle={MAP_STYLE} style={StyleSheet.absoluteFill} logo={false}
      attribution onDidFailLoadingMap={() => setFailed(true)} onDidFinishLoadingMap={() => setFailed(false)}
      onPress={select ? event => {
        const coordinate = event.nativeEvent.lngLat;
        setPin(coordinate);
        select(coordinate);
      } : undefined}>
      <Camera ref={camera} initialViewState={last ? {center:coord(last),zoom:14} : {center:[0,0],zoom:1}} />
      {path.length > 1 && <GeoJSONSource id="journey" data={{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:path}}}>
        <Layer id="journey-line" type="line" paint={{'line-color':'#EC4899','line-width':4,'line-opacity':.88}} />
      </GeoJSONSource>}
      {coordinate && <GeoJSONSource id="pin" data={{type:'Feature',properties:{},geometry:{type:'Point',coordinates:coordinate}}}>
        <Layer id="pin-dot" type="circle" paint={{'circle-color':'#EC4899','circle-radius':8,'circle-stroke-width':3,'circle-stroke-color':'white'}} />
      </GeoJSONSource>}
    </Map>
    {last && <View style={v.mapButton}><IconButton name="locate-outline" label={t('center')}
      onPress={() => camera.current?.jumpTo({center:coord(last),zoom:14})}/></View>}
    {failed && <Pressable style={[v.mapError,{backgroundColor:c.card}]} accessibilityRole="button"
      onPress={() => {setFailed(false);retry(revision+1);}}>
      <Label variant="muted">{t('mapError')} · {t('refresh')}</Label>
    </Pressable>}
  </View>;
}

const icons: Record<string,{name:IconName;color:string}> = {
  telegram:{name:'paper-plane',color:'#208ECB'}, instagram:{name:'logo-instagram',color:'#CA276C'},
  tiktok:{name:'logo-tiktok',color:'#191920'}, safari:{name:'compass',color:'#2074DB'},
  discord:{name:'logo-discord',color:'#5865F2'}, whatsapp:{name:'logo-whatsapp',color:'#14804A'},
  youtube:{name:'logo-youtube',color:'#D92222'},
};

export function AppIcon({app}: {app: string|null|undefined}) {
  const key = app?.trim().toLowerCase() ?? '';
  const info = icons[key] ?? {name:'apps-outline' as const,color:'#8236BB'};
  return <View style={[v.appIcon,{backgroundColor:info.color}]}>
    <Icon name={info.name} color="#fff" size={24}/>
  </View>;
}

export function Header({data, now, lang, t}: {data:Dashboard; now:number; lang:Language; t:Translate}) {
  const c = useColors();
  const state = data.paused ? 'paused' : !data.sync ? 'noData' :
    now - Date.parse(data.observed ?? data.sync) > 7200000 ? 'stale' : 'fresh';
  return <Card glow>
    <View style={styles.row}>
      <LinearGradient colors={[c.button,c.purple]} style={v.avatar}>
        <Label style={{color:'#FFFFFF',fontSize:24,fontWeight:'800'}}>{data.name.trim().slice(0,1).toUpperCase()}</Label>
      </LinearGradient>
      <View style={{flex:1,minWidth:0,gap:3}}>
        <Label variant="title">{data.name}</Label>
        <View style={[styles.row,{gap:6}]}>
          <View style={[v.dot,{backgroundColor:state === 'fresh' ? '#38C99A' : c.subtle}]}/>
          <Label variant="muted">{t(state)}</Label>
        </View>
      </View>
    </View>
    {data.latest.status && <Label>{data.latest.status.text}</Label>}
    <Label variant="muted">{t('sync')} · {time(data.sync,lang)}</Label>
  </Card>;
}

export function ActivityCard({data,t,lang}: {data:Dashboard; t:Translate; lang:Language}) {
  return <Card>
    <Label variant="muted">{t('current')}</Label>
    <View style={styles.row}>
      <AppIcon app={data.activity?.app_name}/>
      <View style={{flex:1}}>
        <Label variant="section">{data.activity?.app_name ?? t('unknown')}</Label>
        <Label variant="muted">{t('estimated')} · {duration(data.duration?.seconds,t)}</Label>
      </View>
    </View>
    <Label variant="muted">{t('receipt')} · {time(data.activity_received,lang)}</Label>
  </Card>;
}

export function LocationDetails({point,address,t,lang}: {point: Point; address?: string|null; t:Translate; lang:Language}) {
  return <Card>
    <View style={styles.row}><Icon name="location-outline"/><Label variant="section">{t('lastLocation')}</Label></View>
    <Label>{address ?? `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`}</Label>
    <Label variant="muted">{time(point.occurred,lang)} · {t('accuracy')} {point.accuracy == null ? '—' : `±${Math.round(point.accuracy)} ${t('meters')}`}</Label>
    <Label variant="muted">{t('speed')} {point.speed == null ? '—' : `${(point.speed*3.6).toFixed(1)} ${t('kmh')}`}</Label>
  </Card>;
}

export function DeviceCard({data,t,lang}: {data:Dashboard; t:Translate; lang:Language}) {
  const device = data.latest.device;
  if (!device) return null;
  return <Card>
    <View style={styles.row}>
      <Icon name={device.charging ? 'battery-charging-outline' : 'battery-half-outline'}/>
      <Label variant="section">{t('battery')} · {device.battery == null ? '—' : `${device.battery}%`}</Label>
    </View>
    <Label variant="muted">{[device.model,device.os && `iOS ${device.os}`,device.network,device.charging && t('charging')].filter(Boolean).join(' · ') || t('unknown')}</Label>
    <Label variant="muted">{time(device.occurred,lang)}</Label>
  </Card>;
}

export function Feed({events,t,lang,title}: {events:Activity[];t:Translate;lang:Language;title?:string}) {
  return <Card>
    <Label variant="section">{title ?? t('feed')}</Label>
    {!events.length && <Label variant="muted">{t('noHistory')}</Label>}
    {events.map(event => {
      const summary = event.event === 'app_opened' ? 'opened' : event.event === 'app_closed' ? 'closed' :
        event.event === 'sharing_paused' ? 'paused' : event.event === 'sharing_resumed' ? 'resumed' :
        event.event === 'zone_enter' || event.event === 'zone_exit' ? event.event : 'updated';
      return <View key={event.id} style={styles.row}>
        {event.label ? <Icon name="location-outline" size={31}/> : <AppIcon app={event.app_name}/>}
        <View style={{flex:1}}>
          <Label>{event.label ?? event.app_name ?? t(summary)}</Label>
          <Label variant="muted">{event.label || event.app_name ? t(summary) + ' · ' : ''}{time(event.occurred,lang)}</Label>
        </View>
      </View>;
    })}
  </Card>;
}

export type Range = { start: Date; end: Date };

function bins(data:History, range:Range) {
  const first = new Date(range.start);
  first.setHours(0,0,0,0);
  const result: {start:Date;seconds:number}[] = [];
  for (let cursor = first; cursor < range.end;) {
    const next = new Date(cursor);
    next.setDate(next.getDate()+1);
    const start = Math.max(+cursor,+range.start), end = Math.min(+next,+range.end);
    const seconds = data.sessions.reduce((sum,item) => item.seconds == null || !item.end ? sum :
      sum + Math.max(0,Math.min(end,Date.parse(item.end))-Math.max(start,Date.parse(item.start)))/1000,0);
    result.push({start:cursor,seconds});
    cursor = next;
  }
  return result;
}

export function Analytics({data,range,t,lang}: {data:History;range:Range;t:Translate;lang:Language}) {
  const c = useColors();
  const values = bins(data,range);
  const max = Math.max(1,...values.map(x=>x.seconds));
  return <>
    <Card>
      <Label variant="section">{t('chart')}</Label>
      {max === 1 && !data.totals.length ? <Label variant="muted">{t('noHistory')}</Label> :
        <View style={{flexDirection:'row',alignItems:'flex-end',gap:3,minHeight:103}}>
          {values.map(bin => <View key={+bin.start} style={{flex:1,alignItems:'center',gap:4}} accessible
            accessibilityLabel={`${bin.start.toLocaleDateString(lang)} · ${duration(bin.seconds,t)}`}>
            <View style={{height:Math.max(3,bin.seconds / max * 80),width:'100%',maxWidth:36,backgroundColor:bin.seconds ? c.pink : c.line,borderRadius:6}}/>
            {values.length <= 8 && <Label variant="muted">{bin.start.getDate()}</Label>}
          </View>)}
        </View>}
    </Card>
    <Card><Label variant="section">{t('usage')}</Label>
      {!data.totals.length && <Label variant="muted">{t('noHistory')}</Label>}
      {data.totals.slice(0,12).map(row => <View key={row.app} style={styles.between}>
        <View style={[styles.row,{flex:1}]}><AppIcon app={row.app}/><Label>{row.app}</Label></View>
        <Label variant="muted">{duration(row.seconds,t)}</Label>
      </View>)}
    </Card>
  </>;
}

const v = StyleSheet.create({
  segments:{flexDirection:'row',padding:4,borderRadius:16,borderWidth:1,gap:3,flexWrap:'wrap'},
  segment:{flexGrow:1,minHeight:37,justifyContent:'center',alignItems:'center',borderRadius:12,paddingHorizontal:7},
  map:{borderRadius:23,borderWidth:1,overflow:'hidden'},
  mapButton:{position:'absolute',right:12,top:12},
  mapError:{position:'absolute',bottom:10,left:10,right:10,borderRadius:12,padding:12},
  appIcon:{width:42,height:42,borderRadius:14,alignItems:'center',justifyContent:'center'},
  avatar:{height:57,width:57,borderRadius:22,alignItems:'center',justifyContent:'center'},
  dot:{width:8,height:8,borderRadius:4},
});
