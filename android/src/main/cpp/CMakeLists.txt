# X-App's glue between Java and Node: one small library that starts Node from the runtime package's libnode.so, found
# at run time, so building it needs no Node headers and no libnode.so. Built only for apps whose daemon runs on the
# phone (the Gradle property xAppPhoneDaemon, which x-app-android sets).
cmake_minimum_required(VERSION 3.22.1)
project(xappnode C)

add_library(xappnode SHARED xapp_node.c)
target_link_libraries(xappnode dl log)
# Android 15 devices may use 16 KB pages.
target_link_options(xappnode PRIVATE "-Wl,-z,max-page-size=16384")
