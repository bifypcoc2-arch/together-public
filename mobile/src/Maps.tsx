import React, { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { LngLat } from '@maplibre/maplibre-react-native';
import { ApiError, Dashboard, History, Zone, request } from './api';
import { Language, Translate, time } from './i18n';
import { Run } from './Profile';
import { Button, Card, IconButton, Input, Label, styles } from './ui';
import { LocationDetails, MapCard } from './views';

export default function Maps({data, history, address, owner, t, lang, run}: {
  data:Dashboard; history:History|null; address:string|null; owner:boolean; t:Translate; lang:Language; run:Run;
}) {
  const [zones,setZones] = useState<Zone[]>([]);
  const [name,setName] = useState('');
  const [lat,setLat] = useState('');
  const [lon,setLon] = useState('');
  const [radius,setRadius] = useState('150');
  const [form,setForm] = useState(false);
  const load = async () => {setZones(await request<Zone[]>('/zones'));};
  useEffect(() => {if (owner) run(load);},[owner]);
  const point = data.latest.location;
  const select = ([x,y]:LngLat) => {setLat(y.toFixed(5));setLon(x.toFixed(5));};
  return <>
    <MapCard point={point} route={history?.locations} select={owner && form ? select : undefined} height={345} t={t}/>
    {point && <LocationDetails point={point} address={address} t={t} lang={lang}/>}
    {history && history.locations.length > 0 && <Card>
      <Label variant="section">{t('movements')}</Label>
      {history.locations.slice(0,20).map(p => <Label variant="muted" key={p.id}>
        {time(p.occurred,lang)} · {p.latitude.toFixed(5)}, {p.longitude.toFixed(5)}
      </Label>)}
    </Card>}
    {owner && <Card>
      <Label variant="section">{t('zones')}</Label>
      {zones.map(zone => <View key={zone.id} style={styles.between}>
        <View style={{flex:1}}><Label>{zone.name}</Label><Label variant="muted">{zone.radius} {t('meters')}</Label></View>
        <IconButton name="trash-outline" label={t('deleteZone')} onPress={() => Alert.alert(t('deleteZone'),zone.name,[
          {text:t('cancel'),style:'cancel'},
          {text:t('deleteZone'),style:'destructive',onPress:() => run(async () => {
            await request('/zones/'+zone.id,'DELETE');await load();
          })},
        ])}/>
      </View>)}
      {form && <>
        <Label variant="muted">{t('zonePrompt')}</Label>
        <Input placeholder={t('zoneName')} value={name} onChangeText={setName} maxLength={40}/>
        <Input placeholder={t('latitude')} value={lat} onChangeText={setLat} keyboardType="numbers-and-punctuation"/>
        <Input placeholder={t('longitude')} value={lon} onChangeText={setLon} keyboardType="numbers-and-punctuation"/>
        <Input placeholder={t('radius')} value={radius} onChangeText={setRadius} keyboardType="number-pad"/>
        <Button label={t('save')} onPress={() => run(async () => {
          const latitude = Number(lat.replace(',','.')), longitude = Number(lon.replace(',','.')), r = Number(radius);
          if (!name.trim() || !lat.trim() || !lon.trim() || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
            Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || !Number.isInteger(r) || r < 50 || r > 5000) {
            throw new ApiError(422,'request_failed');
          }
          await request('/zones','POST',{name,latitude,longitude,radius:r});
          await load();setForm(false);setName('');setLat('');setLon('');
        })}/>
      </>}
      <Button label={t(form ? 'cancel' : 'addZone')} quiet icon={form ? 'close' : 'add'} onPress={() => setForm(!form)}/>
    </Card>}
  </>;
}
