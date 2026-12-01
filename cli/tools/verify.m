#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import <objc/message.h>
#import <dlfcn.h>
int main(int argc,char**argv){@autoreleasepool{
  dlopen("/System/Library/PrivateFrameworks/AnnotationKit.framework/AnnotationKit",RTLD_NOW);
  Class PV=objc_getClass("PVDummySignature"), PL=objc_getClass("AKPVSignaturePayload"), AKS=objc_getClass("AKSignature"), DEC=objc_getClass("AKSignatureDecryptor_Mac");
  [NSKeyedUnarchiver setClass:PV forClassName:@"PVSignature"];
  [NSKeyedUnarchiver setClass:PL forClassName:@"PVSignaturePayload"];
  // inject key into the decryptor singleton (Preview would load it from the login keychain)
  id dec=((id(*)(id,SEL))objc_msgSend)(DEC,sel_getUid("sharedInstance"));
  const char*hex=argv[2]; uint8_t*base=(__bridge void*)dec;
  *(BOOL*)(base+ivar_getOffset(class_getInstanceVariable(DEC,"_keyInitialized")))=YES;
  *(BOOL*)(base+ivar_getOffset(class_getInstanceVariable(DEC,"_haveKey")))=YES;
  uint8_t*k=base+ivar_getOffset(class_getInstanceVariable(DEC,"_key"));
  for(int i=0;i<16;i++){unsigned v;sscanf(hex+2*i,"%2X",&v);k[i]=v;}
  NSDictionary*d=[NSDictionary dictionaryWithContentsOfFile:@(argv[1])];
  for(NSData*item in d[@"items-1"]){
    NSError*e; NSKeyedUnarchiver*u=[[NSKeyedUnarchiver alloc] initForReadingFromData:item error:&e];
    NSMutableSet*cls=[NSMutableSet setWithObjects:PV,PL,nil]; [cls addObjectsFromArray:u.allowedClasses.allObjects];
    id sig=[u decodeObjectOfClasses:cls forKey:NSKeyedArchiveRootObjectKey]; [u finishDecoding];
    printf("outer: %s\n", class_getName([sig class]));
    ((void(*)(id,SEL))objc_msgSend)(sig,sel_getUid("decrypt"));
    BOOL ok=((BOOL(*)(id,SEL))objc_msgSend)(sig,sel_getUid("isDecrypted"));
    id payload=((id(*)(id,SEL))objc_msgSend)(sig,sel_getUid("payload"));
    NSBezierPath*bp=((id(*)(id,SEL))objc_msgSend)(payload,sel_getUid("path"));
    double bl=((double(*)(id,SEL))objc_msgSend)(payload,sel_getUid("baselineHeight"));
    printf("decrypted=%d payload=%s elements=%ld bounds=%s baseline=%.1f\n",ok,class_getName([payload class]),(long)bp.elementCount,NSStringFromRect(bp.bounds).UTF8String,bl);
    if(argc>3){ // render the decrypted path like AKSignatureAnnotationRenderer (non-zero fill)
      NSRect b=bp.bounds; CGFloat pad=10; NSBitmapImageRep*rep=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:(NSInteger)(b.size.width+2*pad)*2 pixelsHigh:(NSInteger)(b.size.height+2*pad)*2 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
      [NSGraphicsContext saveGraphicsState]; NSGraphicsContext.currentContext=[NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
      CGContextRef c=NSGraphicsContext.currentContext.CGContext; CGContextSetRGBFillColor(c,1,1,1,1); CGContextFillRect(c,CGRectMake(0,0,rep.pixelsWide,rep.pixelsHigh));
      CGContextScaleCTM(c,2,2); CGContextTranslateCTM(c,pad-b.origin.x,pad-b.origin.y); CGContextSetRGBFillColor(c,0,0,0,1); CGContextAddPath(c,bp.CGPath); CGContextFillPath(c);
      [NSGraphicsContext restoreGraphicsState]; [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:@(argv[3]) atomically:YES];
    }
    // same as _createAKSignaturesFromPVDummySignatures:
    CGPathRef cg=bp.CGPath;
    id aks=((id(*)(id,SEL,id,CGPathRef,double,id))objc_msgSend)([AKS alloc],sel_getUid("initWithDrawing:path:baselineOffset:creationDate:"),nil,cg,bl,[NSDate date]);
    NSData*arch=[NSKeyedArchiver archivedDataWithRootObject:aks requiringSecureCoding:YES error:&e];
    printf("AKSignature keychain blob: %lu bytes err=%s\n",(unsigned long)arch.length,e?e.description.UTF8String:"none");
    id back=[NSKeyedUnarchiver unarchivedObjectOfClass:AKS fromData:arch error:&e];
    CGPathRef p2=((CGPathRef(*)(id,SEL))objc_msgSend)(back,sel_getUid("path"));
    printf("roundtrip AKSignature path bounds=%s err=%s\n",NSStringFromRect(CGPathGetBoundingBox(p2)).UTF8String,e?e.description.UTF8String:"none");
  }
}}
