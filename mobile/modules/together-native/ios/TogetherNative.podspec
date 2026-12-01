Pod::Spec.new do |s|
  s.name           = 'TogetherNative'
  s.version        = '1.0.0'
  s.summary        = 'Together private automation credential storage'
  s.description    = 'Together keychain configuration for personal Shortcuts automations'
  s.author         = 'Together'
  s.license        = { :type => 'UNLICENSED' }
  s.homepage       = 'https://expo.dev'
  s.platform       = :ios, '15.1'
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
end
