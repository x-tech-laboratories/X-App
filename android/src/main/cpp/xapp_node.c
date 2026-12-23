// Starts Node in this process: node::Start(argc, argv), found with dlsym in the libnode.so that NodeRuntime loaded from
// the runtime package, so X-App is built without Node's headers or library. Node's stdout and stderr go to a file the
// Java side reads back, since an app's own go nowhere.

#include <dlfcn.h>
#include <fcntl.h>
#include <jni.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <android/log.h>

#define TAG "XAppDaemon"

// node::Start(int, char**), as the C++ compiler names it.
static const char start_symbol[] = "_ZN4node5StartEiPPc";
typedef int (*node_start)(int, char**);

// Already loaded by System.load, so the lookup only finds it: in the global group first, then by its path.
static node_start find_start(const char* libnode_path) {
  void* found = dlsym(RTLD_DEFAULT, start_symbol);
  if (found) return (node_start)found;
  void* handle = dlopen(libnode_path, RTLD_NOW | RTLD_NOLOAD);
  if (!handle) handle = dlopen(libnode_path, RTLD_NOW);
  if (!handle) {
    __android_log_print(ANDROID_LOG_ERROR, TAG, "dlopen %s: %s", libnode_path, dlerror());
    return NULL;
  }
  found = dlsym(handle, start_symbol);
  if (!found) __android_log_print(ANDROID_LOG_ERROR, TAG, "dlsym %s: %s", start_symbol, dlerror());
  return (node_start)found;
}

JNIEXPORT jint JNICALL Java_com_xtechlaboratories_xlibs_DaemonService_start_1node(JNIEnv* env, jclass type, jstring jlibnode, jobjectArray jargs, jstring jlog) {
  const char* libnode = (*env)->GetStringUTFChars(env, jlibnode, NULL);
  node_start start = find_start(libnode);
  (*env)->ReleaseStringUTFChars(env, jlibnode, libnode);
  if (!start) return -101;

  const char* log_path = (*env)->GetStringUTFChars(env, jlog, NULL);
  int fd = open(log_path, O_WRONLY | O_CREAT | O_APPEND, 0600);
  (*env)->ReleaseStringUTFChars(env, jlog, log_path);
  if (fd < 0) return -100;
  dup2(fd, STDOUT_FILENO);
  dup2(fd, STDERR_FILENO);
  close(fd);

  // libuv wants the argv strings next to each other in one block, which it may write over for the process title.
  jsize argc = (*env)->GetArrayLength(env, jargs);
  size_t total = 0;
  for (jsize at = 0; at < argc; at++) {
    jstring arg = (jstring)(*env)->GetObjectArrayElement(env, jargs, at);
    total += (size_t)(*env)->GetStringUTFLength(env, arg) + 1;
    (*env)->DeleteLocalRef(env, arg);
  }
  char* block = calloc(total, 1);
  char** argv = calloc((size_t)argc + 1, sizeof(char*));
  if (!block || !argv) return -102;
  char* next = block;
  for (jsize at = 0; at < argc; at++) {
    jstring arg = (jstring)(*env)->GetObjectArrayElement(env, jargs, at);
    const char* text = (*env)->GetStringUTFChars(env, arg, NULL);
    size_t length = strlen(text) + 1;
    memcpy(next, text, length);
    argv[at] = next;
    next += length;
    (*env)->ReleaseStringUTFChars(env, arg, text);
    (*env)->DeleteLocalRef(env, arg);
  }
  argv[argc] = NULL;

  __android_log_print(ANDROID_LOG_INFO, TAG, "node::Start with %d arguments", (int)argc);
  int code = start((int)argc, argv);
  fflush(stdout);
  fflush(stderr);
  __android_log_print(ANDROID_LOG_INFO, TAG, "node::Start returned %d", code);
  // The block stays: Node may still point into it.
  return code;
}
