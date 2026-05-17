#!/usr/bin/env ruby
# Surgically add new Swift files to the WOTANN target without touching
# anything else. Use this instead of `xcodegen generate` when project.yml
# is out of sync with reality and you just want to register a handful of
# new files. Idempotent — running twice is a no-op.
#
# Usage: ruby ios/scripts/add-files-to-pbxproj.rb path/relative/to/ios.swift [path2.swift...]

require "xcodeproj"
require "pathname"

project_path = File.expand_path("../WOTANN.xcodeproj", __dir__)
project = Xcodeproj::Project.open(project_path)
main_target = project.targets.find { |t| t.name == "WOTANN" } or abort "WOTANN target not found"
main_group = project.main_group

added = 0
skipped = 0

ARGV.each do |rel|
  # Find by full path so we don't accidentally match a different copy.
  abs_path = File.expand_path(rel, File.dirname(project_path))
  unless File.exist?(abs_path)
    warn "skip (missing): #{rel}"
    next
  end

  # Check for an existing reference — match either by `path` or `real_path`.
  existing = project.files.find do |f|
    next false if f.path.nil?
    f.real_path.to_s == abs_path
  end
  if existing
    # Make sure it's a build-phase source for the WOTANN target.
    in_phase = main_target.source_build_phase.files.any? { |bf| bf.file_ref == existing }
    unless in_phase
      main_target.source_build_phase.add_file_reference(existing)
      added += 1
      puts "added to build phase: #{rel}"
    else
      skipped += 1
      puts "already in build phase: #{rel}"
    end
    next
  end

  # Find or create the group hierarchy matching the path under WOTANN/.
  parts = Pathname.new(rel).each_filename.to_a
  parts.unshift("ios") if parts.first != "ios" && File.dirname(project_path).split(File::SEPARATOR).include?("ios")
  # Walk: ios/WOTANN/Views/Settings/ModelTierBadgeView.swift
  # We want the WOTANN group under main_group, then descend.
  group = main_group
  # First segment is "ios" — skip; pbxproj is rooted at ios/.
  parts = parts[1..] if parts.first == "ios"
  parts[0..-2].each do |segment|
    child = group.children.find { |c| c.respond_to?(:name) && c.display_name == segment }
    group = child || group.new_group(segment, segment)
  end
  file_ref = group.new_reference(parts.last)
  main_target.source_build_phase.add_file_reference(file_ref)
  added += 1
  puts "created + added: #{rel}"
end

project.save
puts "done — added: #{added}, skipped: #{skipped}"
