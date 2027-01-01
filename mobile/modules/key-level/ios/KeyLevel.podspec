Pod::Spec.new do |s|
  s.name = 'KeyLevel'
  s.version = '0.0.1'
  s.summary = 'Where the system keeps a key'
  s.license = 'MIT'
  s.author = 'Office Species'
  s.homepage = 'https://github.com/ginstrom/office-species'
  s.platforms = { :ios => '16.4' }
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
