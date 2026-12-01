import React, { createContext, useContext, useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, Text, TextInput, TextInputProps, View, ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';

export const dark = {bg:'#0D0D12', card:'#191920', elevated:'#23232C', text:'#FFFFFF',
  subtle:'#92929F', line:'#2B2B35', pink:'#EC4899', purple:'#A855F7', button:'#B42267', glow:'#351329'};
export const light = {bg:'#F9F4F8', card:'#FFFFFF', elevated:'#F5ECF3', text:'#191523',
  subtle:'#64596C', line:'#E9DCE7', pink:'#B52169', purple:'#803CC3', button:'#B42267', glow:'#F7D8EC'};
export const Theme = createContext(dark);
export type IconName = React.ComponentProps<typeof Ionicons>['name'];
export const useColors = () => useContext(Theme);
export const tap = () => { void Haptics.selectionAsync().catch(() => undefined); };

export function Icon({name, size = 21, color}: {name: IconName; size?: number; color?: string}) {
  const c = useColors();
  return <Ionicons name={name} size={size} color={color ?? c.pink} />;
}

export function Label({children, variant = 'body', style}: {
  children: React.ReactNode; variant?: 'body'|'title'|'hero'|'muted'|'section'; style?: object;
}) {
  const c = useColors();
  const color = variant === 'muted' ? c.subtle : c.text;
  return <Text style={[typography[variant], {color}, style]}>{children}</Text>;
}

const typography = StyleSheet.create({
  body: {fontSize: 16, lineHeight: 23}, title: {fontSize: 27, fontWeight: '700', letterSpacing: -.7},
  hero: {fontSize: 38, fontWeight: '800', letterSpacing: -1.6},
  muted: {fontSize: 13, lineHeight: 20}, section: {fontSize: 19, fontWeight: '700', letterSpacing: -.25},
});

export function Card({children, glow = false, style}: {children: React.ReactNode; glow?: boolean; style?: ViewStyle}) {
  const c = useColors();
  return <View style={[styles.card, {backgroundColor:c.card, borderColor:c.line}, style]}>
    {glow && <LinearGradient colors={[c.glow,c.card,c.card]} start={{x:1,y:0}} end={{x:0,y:1}} style={StyleSheet.absoluteFill} />}
    {children}
  </View>;
}

export function Button({label, onPress, icon, quiet = false, disabled = false, danger = false}: {
  label: string; onPress: () => void; icon?: IconName; quiet?: boolean; disabled?: boolean; danger?: boolean;
}) {
  const c = useColors();
  const color = quiet ? (danger ? c.pink : c.text) : '#FFFFFF';
  return <Pressable onPress={() => { tap(); onPress(); }} disabled={disabled}
    accessibilityRole="button" accessibilityState={{disabled}}
    style={({pressed}) => [styles.button, {backgroundColor:quiet ? c.elevated : c.button,
      opacity:disabled ? .45 : pressed ? .74 : 1}]}>
    {icon && <Icon name={icon} color={color} size={18}/>}
    <Text style={{color, fontWeight:'700', fontSize:15, flexShrink:1, textAlign:'center'}}>{label}</Text>
  </Pressable>;
}

export function Input({style, ...props}: TextInputProps) {
  const c = useColors();
  return <TextInput {...props} accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
    placeholderTextColor={c.subtle} autoCorrect={props.autoCorrect ?? false}
    style={[styles.input, {color:c.text,borderColor:c.line,backgroundColor:c.bg}, style]}/>;
}

export function IconButton({name, label, onPress}: {name: IconName; label: string; onPress: () => void}) {
  const c = useColors();
  return <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={() => {tap(); onPress();}}
    style={({pressed}) => [styles.iconButton,{backgroundColor:c.elevated,opacity:pressed ? .7 : 1}]}>
    <Icon name={name}/>
  </Pressable>;
}

export function Skeleton() {
  const c = useColors();
  const opacity = useRef(new Animated.Value(.45)).current;
  useEffect(() => {
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(opacity,{toValue:1,duration:650,useNativeDriver:true}),
      Animated.timing(opacity,{toValue:.45,duration:650,useNativeDriver:true}),
    ]));
    animation.start();
    return () => animation.stop();
  }, [opacity]);
  return <Animated.View style={{gap:14,opacity}} accessibilityState={{busy:true}}>
    {[90,112,220].map(height => <View key={height} style={{height,backgroundColor:c.card,borderRadius:24}}/>)}
  </Animated.View>;
}

export const styles = StyleSheet.create({
  card:{borderRadius:24,borderWidth:1,padding:16,gap:12,overflow:'hidden'},
  row:{flexDirection:'row',alignItems:'center',gap:12},
  between:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:10},
  button:{minHeight:46,borderRadius:15,paddingVertical:10,paddingHorizontal:13,justifyContent:'center',alignItems:'center',flexDirection:'row',gap:8},
  input:{minHeight:48,borderRadius:14,borderWidth:1,paddingHorizontal:13,paddingVertical:8,fontSize:15},
  iconButton:{height:44,width:44,borderRadius:15,alignItems:'center',justifyContent:'center'},
  stack:{gap:12},
});
