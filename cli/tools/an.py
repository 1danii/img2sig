import lldb, re
def imm(x): return int(x.strip().lstrip('#'),0)
def sym(t,a):
    s=t.ResolveLoadAddress(a).GetSymbol()
    return s.GetName() if s and s.IsValid() else None
def stub(t,p,tgt):
    n=sym(t,tgt)
    if n: return n
    st=t.ReadInstructions(lldb.SBAddress(tgt,t),2)
    if st.GetSize()<2 or st[0].GetMnemonic(t)!='adrp': return None
    o0=[x.strip() for x in st[0].GetOperands(t).split(',')]; o1=[x.strip() for x in st[1].GetOperands(t).split(',')]
    pg=(tgt&~0xfff)+(imm(o0[1])<<12); err=lldb.SBError()
    if st[1].GetMnemonic(t)=='add':
        ea=pg+imm(o1[2])
        if o0[0]=='x1': return '-['+p.ReadCStringFromMemory(ea,200,err)+']'
        if o0[0]=='x17': return sym(t,p.ReadPointerFromMemory(ea,err))
    if st[1].GetMnemonic(t)=='ldr':
        mm=re.search(r'#(0x[0-9a-f]+|\d+)\]',st[1].GetOperands(t))
        ea=pg+int(mm.group(1),0); ptr=p.ReadPointerFromMemory(ea,err)
        return sym(t,ptr) or ('-['+p.ReadCStringFromMemory(ptr,200,err)+']')
def run(debugger, command, result, d):
    t=debugger.GetSelectedTarget(); p=t.GetProcess()
    start,count=[int(x,0) for x in command.split()]
    insts=t.ReadInstructions(lldb.SBAddress(start,t),count); regs={}; out=[]
    for i in insts:
        a=i.GetAddress().GetLoadAddress(t); m=i.GetMnemonic(t); o=i.GetOperands(t); c=i.GetComment(t) or ''
        ops=[x.strip() for x in o.split(',')]; note=c; err=lldb.SBError()
        try:
            if m=='adrp': regs[ops[0]]=(a&~0xfff)+(imm(ops[1])<<12)
            elif m=='ldr':
                mm=re.match(r'\[(x\d+), #(0x[0-9a-f]+|\d+)\]',', '.join(ops[1:]))
                if mm and mm.group(1) in regs:
                    ptr=p.ReadPointerFromMemory(regs[mm.group(1)]+int(mm.group(2),0),err)
                    note+=' => '+str(sym(t,ptr) or p.ReadCStringFromMemory(ptr,200,err) or hex(ptr))
            elif m=='add' and len(ops)>2 and ops[1] in regs and not c:
                ea=regs[ops[1]]+imm(ops[2]); note+=' => '+str(sym(t,ea) or repr(p.ReadCStringFromMemory(ea,200,err)))
            elif m in('bl','b') and ops[0].startswith('0x'):
                note+=' => '+str(stub(t,p,int(ops[0],0)))
        except Exception as e: note+=' !'+str(e)
        out.append(f"{a:#x} {m:6} {o:40} {note}")
    print("\n".join(out))
def __lldb_init_module(debugger, d):
    debugger.HandleCommand('command script add -f an.run an')
