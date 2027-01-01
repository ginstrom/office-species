require 'xcodeproj'
# ruby project.rb <folder outside the repository>: a UI test around Driver.swift. xcodeproj comes with CocoaPods.
d=File.expand_path(ARGV[0])
p=Xcodeproj::Project.new(d+'/Driver.xcodeproj')
t=p.new_target(:ui_test_bundle,'Driver',:ios,'16.4')
t.add_file_references([p.new_file(File.join(__dir__,'Driver.swift'))])
t.build_configurations.each{|c| c.build_settings.merge!('PRODUCT_BUNDLE_IDENTIFIER'=>'com.officespecies.driver','GENERATE_INFOPLIST_FILE'=>'YES','SWIFT_VERSION'=>'5.0','CODE_SIGNING_ALLOWED'=>'NO','TARGETED_DEVICE_FAMILY'=>'1')}
p.save
s=Xcodeproj::XCScheme.new; s.add_test_target(t); s.add_build_target(t); s.save_as(p.path,'Driver')
