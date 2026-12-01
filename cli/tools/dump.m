#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#import <dlfcn.h>
int main(int argc,char**argv){@autoreleasepool{
  const char* fws[]={"/System/Library/PrivateFrameworks/AnnotationKit.framework/AnnotationKit","/System/Library/PrivateFrameworks/MarkupUI.framework/MarkupUI","/System/Library/PrivateFrameworks/PencilKit.framework/PencilKit",NULL};
  for(int i=0;fws[i];i++){ if(!dlopen(fws[i],RTLD_NOW)) printf("fail %s %s\n",fws[i],dlerror());}
  unsigned n; Class*cl=objc_copyClassList(&n);
  const char*filt=argc>1?argv[1]:"Signature";
  for(unsigned i=0;i<n;i++){const char*name=class_getName(cl[i]); if(!strcasestr(name,filt))continue;
    const char*img=class_getImageName(cl[i]);
    printf("\n== %s : %s  [%s]\n",name, class_getSuperclass(cl[i])?class_getName(class_getSuperclass(cl[i])):"-", img?img:"");
    if(argc>2){
    unsigned m; Method*ms=class_copyMethodList(object_getClass(cl[i]),&m); for(unsigned j=0;j<m;j++)printf("  + %s\n",sel_getName(method_getName(ms[j])));
    ms=class_copyMethodList(cl[i],&m); for(unsigned j=0;j<m;j++)printf("  - %s  %s  %p\n",sel_getName(method_getName(ms[j])),method_getTypeEncoding(ms[j]),(void*)method_getImplementation(ms[j]));
    unsigned p; Ivar*iv=class_copyIvarList(cl[i],&p); for(unsigned j=0;j<p;j++)printf("  ivar %s %s\n",ivar_getName(iv[j]),ivar_getTypeEncoding(iv[j]));
    }
  }
}}
