import PastelExport from './PastelExport.jsx';
import {preferredThermalPaper,rememberThermalPaper,receiptPageRule} from './receiptPaper.js';
import {createAsyncState,paymentAttemptFor,finishPaymentAttempt} from './asyncState.js';
import {createErrorOwnership} from './errorOwnership.js';
import {useBoundedRefresh} from './useBoundedRefresh.js';
import {flushSync} from 'react-dom';
import {createRequestScope,stopRequestScope,staleRequest,fieldsFromError} from './requestScope.js';
import {useModalFocus} from './modalFocus.js';
import FormFeedback from './FormFeedback.jsx';
import {validateStaff,staffErrorFields} from './staffValidation.js';
import {checkInAvailability,serverTimeEstimate} from './checkInAvailability.js';
import { saveJournalFile } from "./journalDownload.js";
import { useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import "./print.css";
import EndOfShift from "./EndOfShift.jsx";
import RoomKeyManagement from "./RoomKeyManagement.jsx";
import RoomKeyScanDialog from "./RoomKeyScanDialog.jsx";
import BookingManagement from "./BookingManagement.jsx";
import { requireRoomKeyScanning, requireRoomKeyCheckout } from "./roomKeyScan.js";

import "./ui-theme.css";

const API_BASE_URL = "/api";

function localDateTime(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function formatDateTime(dateString) {
  if (!dateString) return "-";
  return new Date(dateString).toLocaleString("en-GB", {timeZone:"Africa/Harare"});
}


const availabilityKey = room => room.bedNumber == null ? String(room.id) : `${room.id}:${room.bedNumber}`;
const bedLabel = booking => booking.bedNumber == null ? "" : ` · Bed ${booking.bedNumber}`;
const isDormitory = type => ["dormitory","dorm","students"].includes(type.trim().toLowerCase());

function BedStatusList({room, onClean}) {
  if (!room.beds?.length) return null;
  return <ul>{room.beds.map(bed => <li key={bed.number}>
    Bed {bed.number} · {bed.status}
    {bed.status === "cleaning" && room.isClean && <button type="button" className="btn btn-secondary btn-xs"
      aria-label={`Mark room ${room.number} bed ${bed.number} cleaned`} onClick={() => onClean(room.id,bed.number)}>Mark cleaned</button>}
  </li>)}</ul>;
}

export default function App(){
 const [sessionKey,setSessionKey]=useState(0);
 return <Application key={sessionKey} invalidateSession={()=>{localStorage.removeItem('token');localStorage.removeItem('user');setSessionKey(key=>key+1);}}/>;
}
function Application({invalidateSession}) {
  const [token, setToken] = useState(() => localStorage.getItem("token") || "");
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem("user");
    return saved ? JSON.parse(saved) : null;
  });

  const sessionRequests=useRef(createRequestScope());
  sessionRequests.current.token=token;
  useEffect(()=>{const scope=sessionRequests.current;scope.active=true;return()=>stopRequestScope(scope);},[]);
  const clientRequest=useRef(0), clientSelection=useRef(null), editTarget=useRef(null),confirmationTarget=useRef(null);
  const [formProblem,setFormProblem]=useState({message:'',fields:{}});
  const [modalBusy,setModalBusy]=useState(false);const modalSubmitting=useRef(false);
  const receiptRequests=useRef({sequence:0}),receiptOverlay=useRef(null),receiptChannel=useRef(null),printSubmitting=useRef(false);
  const [printingReceipt,setPrintingReceipt]=useState(false),[balancePageBusy,setBalancePageBusy]=useState(false);
  const asyncOwnership=useRef(null);if(!asyncOwnership.current)asyncOwnership.current=createAsyncState(()=>sessionRequests.current);
  const asyncState=asyncOwnership.current;const viewContext=useRef(null);
  const [activeTab, setActiveTab] = useState("dashboard");
  const [adminSubTab, setAdminSubTab] = useState("users");

  const [dashboard, setDashboard] = useState({
    rooms: [],
    bookings: [],
    payments: [],
    monthlySummary: { bookingsMade: 0, bookedNights: 0, paymentsTotal: 0 },
    roomTypes: [],
    settings: { system_name: "Accommo System", currency: "USD", tax_rate: "0.0" },
    notifications: {
      todayArrivals: [],
      todayDepartures: [],
      lateCheckouts: [],
      outstandingPayments: [],
      roomsAwaitingCleaning: [],
      upcomingReservations: [],
      totalCount: 0
    }
  });

  const [notificationsOpen, setNotificationsOpen] = useState(false);

  // Admin Data lists
  const [usersList, setUsersList] = useState([]);
  const [adminRoomTypesList, setAdminRoomTypesList] = useState([]);
  const [auditLogsList, setAuditLogsList] = useState([]);
  const [auditFilters,setAuditFilters] = useState({employee:"",from:"",to:"",action:"",entityType:"",entityId:""});
  const [auditOffset,setAuditOffset] = useState(0);
  const [auditHasMore,setAuditHasMore] = useState(false);
  const [passwordChange,setPasswordChange] = useState({currentPassword:"",password:""});
  const [backupsList, setBackupsList] = useState([]);
  const [protectedBackupReady, setProtectedBackupReady] = useState(null);
  const [backupBusy, setBackupBusy] = useState(false);

  // Form states
  const [showLoginPassword,setShowLoginPassword]=useState(false);
  const [signingIn,setSigningIn]=useState(false);
  const [roomSearch,setRoomSearch]=useState("");
  const [paymentSearch,setPaymentSearch]=useState("");
  const [customerRecordType,setCustomerRecordType]=useState("all");
  const [loginForm, setLoginForm] = useState({ email: "", password: "" });
  const [bookingForm, setBookingForm] = useState({ roomId: "", guestName: "", clientId: "", expectedNights: 1, source: "manual" });
  const [paymentForm, setPaymentForm] = useState({ bookingId: "", amount: "", method: "cash", reference: "" });
  const [policy, setPolicy] = useState({ policy: { mode: "full", deposit_percent: 50, deposit_fixed: 0 }, acceptedMethods: ["cash", "card", "bank_transfer", "mobile_money"] });
  const [policyForm, setPolicyForm] = useState({ mode: "full", deposit_percent: 50, deposit_fixed: 0, accepted_methods: "cash, card, bank_transfer, mobile_money" });
  const [exceptionForm, setExceptionForm] = useState({ bookingId: "", reason: "" });

  // Client states
  const [bookingMode, setBookingMode] = useState("new"); // "new" or "existing"
  const [clients, setClients] = useState([]);
  const [customerTypesEnabled,setCustomerTypesEnabled]=useState(false);
  const [customerType,setCustomerType]=useState('individual');
  const [companyId,setCompanyId]=useState('');
  const [companyForm,setCompanyForm]=useState({company_name:'',contact_number:'',vat_number:'',tin_number:'',physical_address:''});
  const notesWrites=useRef(new Set());const [,setNotesRevision]=useState(0);
  const [selectedClient, setSelectedClient] = useState(null);
  const [clientDetail, setClientDetail] = useState(null);
  const [searchClient, setSearchClient] = useState("");
  const [newClientForm, setNewClientForm] = useState({ first_name: "", surname: "", national_id: "", contact_number: "", nok_name: "", nok_contact: "", email: "", notes: "" });
  const [editClientForm, setEditClientForm] = useState({ physical_address: "", first_name: "", surname: "", national_id: "", contact_number: "", nok_name: "", nok_contact: "", email: "", phone: "", notes: "", name: "" });
  const [registeringCustomer, setRegisteringCustomer] = useState(false);
  const [creatingBooking, setCreatingBooking] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [scanTarget, setScanTarget] = useState(null);
  const [serverClock,setServerClock]=useState(null);
  const [,setAdmissionTick]=useState(0);
  useEffect(()=>{if(!token)return;const timer=setInterval(()=>setAdmissionTick(v=>v+1),1000);return()=>clearInterval(timer);},[token]);
  const [recordingPayment, setRecordingPayment] = useState(false);
  const paymentAttempt = useRef(null);
  const [showEditClientModal, setShowEditClientModal] = useState(false);
  // Guided workflow + receipts + admin summary
  const [availRooms, setAvailRooms] = useState([]);
  const [availQuery, setAvailQuery] = useState(() => {
    const start = new Date(); start.setMinutes(0, 0, 0);
    return { start: localDateTime(start), end: localDateTime(new Date(start.getTime() + 86400000)) };
  });
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [availabilityRevision, setAvailabilityRevision] = useState(0);
  const availabilityContext=useRef(null),availabilityFlight=useRef(null),availabilitySequence=useRef(0),lastAvailabilityInterval=useRef(null),lastAvailabilityRevision=useRef(availabilityRevision),dashboardFlight=useRef(null),viewFlight=useRef(null);
  availabilityContext.current={token,start:availQuery.start,end:availQuery.end};
  const [confirmCard, setConfirmCard] = useState(null);
  const [receiptView, setReceiptView] = useState(null);
  const [receiptLookup, setReceiptLookup] = useState("");
  const receiptLookupOwner=useRef(receiptLookup);
  const [receiptPrintView, setReceiptPrintView] = useState(null);
  const [thermalPaper,setThermalPaper]=useState(()=>preferredThermalPaper());
  const [receiptPaper,setReceiptPaper]=useState('a4');
  const [adminSummary, setAdminSummary] = useState(null);
  const [summaryStaffFilter,setSummaryStaffFilter] = useState('');
  const [summaryStaffOptions,setSummaryStaffOptions] = useState([]);
  const [financialReport, setFinancialReport] = useState(null);
  const [reportFilters, setReportFilters] = useState({ from: "", to: "", groupBy: "day" });

  // Admin Form states
  const [userForm, setUserForm] = useState({ id: null, name: "", email: "", password: "", role: "matron" });
  const [userFormMode, setUserFormMode] = useState("create"); // 'create' or 'edit'
  const [userFormOpen, setUserFormOpen] = useState(false);
  const [staffErrors,setStaffErrors]=useState({});
  const [staffError,setStaffError]=useState("");
  const [savingStaff,setSavingStaff]=useState(false);
  const staffSubmitting=useRef(false);

  const [passwordResetState, setPasswordResetState] = useState({ open: false, userId: null, email: "", password: "" });

  const [roomTypeForm, setRoomTypeForm] = useState({ id: null, name: "", price: 0 });
  const [roomTypeFormMode, setRoomTypeFormMode] = useState("create");
  const [roomTypeFormOpen, setRoomTypeFormOpen] = useState(false);

  const [roomForm, setRoomForm] = useState({ id: null, number: "", bedType: "", status: "vacant" });
  const [roomFormMode, setRoomFormMode] = useState("create");
  const [roomFormOpen, setRoomFormOpen] = useState(false);
  const [roomFormError, setRoomFormError] = useState("");

  const [systemSettingsForm, setSystemSettingsForm] = useState({ system_name: "", currency: "", tax_rate: "" });

  const settingsBaseline=useRef(JSON.stringify(systemSettingsForm)),policyBaseline=useRef(JSON.stringify(policyForm));
  const [error, setErrorState] = useState("");
  const errorOwnership=useRef(null);
  if(!errorOwnership.current)errorOwnership.current=createErrorOwnership(setErrorState);
  const errorOwner=errorOwnership.current,setError=errorOwner.set;
  const [info, setInfo] = useState("");
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const formModalKey=receiptPrintView?'receipt':user?.role==='manager'&&userFormOpen?'staff':user?.role==='manager'&&passwordResetState.open?'reset':user?.role==='manager'&&roomTypeFormOpen?'type':user?.role==='manager'&&roomFormOpen?'room':showEditClientModal?'client':null;
  useModalFocus(formModalKey);
  useEffect(()=>{setFormProblem({message:'',fields:{}});},[formModalKey]);
  useEffect(()=>{
    const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('ywca-payment-state'):null;
    receiptChannel.current=channel;
    if(channel)channel.onmessage=()=>invalidateReceipts();
    return()=>{channel?.close();receiptChannel.current=null;};
  },[]);
  useEffect(()=>{if(!receiptPrintView)return;const key=e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='p'){e.preventDefault();printCurrentReceipt();}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[receiptPrintView]);

  viewContext.current={activeTab,adminSubTab,summaryStaffFilter,reportFilters,auditFilters,paymentForm,bookingForm,availQuery,newClientForm,companyForm,companyId,customerType,editClientForm,userForm,userFormMode,userFormOpen,passwordResetState,roomTypeForm,roomTypeFormMode,roomTypeFormOpen,roomForm,roomFormMode,roomFormOpen,systemSettingsForm,policyForm,exceptionForm,selectedClient,clientDetail,dashboard,showEditClientModal,receiptPrintView,formModalKey};
  function readTicket(key,keys=[],matches=()=>true){const request=asyncState.begin(key,()=>keys.map(key=>key.split('.').reduce((value,part)=>value?.[part],viewContext.current)));return {...request,current:()=>request.current()&&matches()};}
  function savedInfo(message){if(sessionRequests.current.active)setInfo(previous=>previous&&previous!==message?previous+' '+message:message);}
  function savedWarning(message,owner){if(!errorOwner.setIfCurrent(owner,message))savedInfo(message);}
  function mutationTicket(key,keys=[]){
    const request=readTicket('mutation:'+key,['activeTab','adminSubTab','formModalKey',...keys]);let receiptSequence=receiptRequests.current.sequence,owner=errorOwner.capture();
    return {...request,get owner(){return owner;},receiptCurrent(){return request.active()&&receiptRequests.current.sequence===receiptSequence;},receiptInvalidated(before,after){if(request.active()&&receiptSequence===before)receiptSequence=after;},claim(){owner=errorOwner.capture();},fail(error){if(request.active()&&error.name!=='AbortError'){if(!request.current()||!errorOwner.setIfCurrent(owner,error.message))savedInfo('An earlier operation failed: '+error.message);}},saved(message){if(request.active())savedInfo(message);}};
  }
  function invalidateBusinessReads(path,body,known={}){
    let payload={};try{payload=typeof body==='string'?JSON.parse(body):{};}catch{}
    const current=viewContext.current,bookingPath=path.match(/^\/bookings\/(\d+)/),paymentPath=path.match(/^\/payments\/(\d+)/),clientPath=path.match(/^\/clients\/(\d+)/);
    const payment=paymentPath?current.dashboard?.payments?.find(row=>row.id===Number(paymentPath[1])):null;
    const bookingId=Number(known.bookingId||bookingPath?.[1]||payload.bookingId||payment?.bookingId)||null;
    const booking=current.dashboard?.bookings?.find(row=>row.id===bookingId);
    const clientIds=known.clientIds||[clientPath?.[1],payload.clientId,payload.companyId,booking?.clientId,booking?.companyId].map(Number).filter(id=>Number.isSafeInteger(id)&&id>0);
    if(/^\/bookings|^\/payments/.test(path)){asyncState.invalidate('dashboard','financial','balances','summary','clients');setAdminSummary(null);setFinancialReport(null);}
    if(/^\/rooms/.test(path))asyncState.invalidate('dashboard','summary');
    if(/^\/clients/.test(path))asyncState.invalidate('clients','dashboard');
    if(bookingId&&Number(confirmationTarget.current)===bookingId)asyncState.invalidate('confirmation');
    if(clientIds.includes(Number(clientSelection.current)))asyncState.invalidate('client-detail');
    if(/^\/admin\/users/.test(path))asyncState.invalidate('users','audit','summary');
    if(/^\/admin\/(rooms|room-types)/.test(path))asyncState.invalidate('room-types','dashboard');
    if(path==='/admin/settings')asyncState.invalidate('settings','dashboard');
    if(path==='/payment-policy')asyncState.invalidate('policy','dashboard');
    if(path==='/backups/run')asyncState.invalidate('backups');
    return {bookingId,clientIds};
  }

  // Save token changes
  useEffect(() => {
    if (token) {
      localStorage.setItem("token", token);
    } else {
      localStorage.removeItem("token");
    }
  }, [token]);

  // Save user changes
  useEffect(() => {
    if (user) {
      localStorage.setItem("user", JSON.stringify(user));
    } else {
      localStorage.removeItem("user");
    }
  }, [user]);

  const rooms = dashboard.rooms;
  const selectedRoom = availRooms.find(r => availabilityKey(r) === bookingForm.roomId);
  const billableNights = Math.ceil((new Date(availQuery.end) - new Date(availQuery.start)) / 86400000);
  const currentBooking = dashboard.bookings.find(b => b.id === Number(paymentForm.bookingId));
  const admission=checkInAvailability(currentBooking,serverTimeEstimate(serverClock,performance.now()));
  const canCheckIn = admission.allowed && currentBooking?.status === "expected" && (currentBooking.hasException || Number(currentBooking.verifiedPaid || 0) >= Number(currentBooking.requiredAmount || 0) - 0.009);
  const bookings = dashboard.bookings;

  const roomById = useMemo(() => {
    const map = {};
    rooms.forEach((room) => {
      map[room.id] = room;
    });
    return map;
  }, [rooms]);





  const currencySymbol = useMemo(() => {
    const curr = dashboard.settings.currency || "USD";
    if (curr === "USD") return "$";
    if (curr === "EUR") return "€";
    if (curr === "GBP") return "£";
    return curr + " ";
  }, [dashboard.settings.currency]);

  async function apiRequest(path, options = {}, authToken = token) {
    const scope=sessionRequests.current;
    const {receiptInvalidated,...httpOptions}=options;
    if(!scope.active)throw staleRequest();
    const mutation=options.method&&!['GET','HEAD'].includes(options.method.toUpperCase())&&!path.endsWith('/amendment-quote');
    const controller=new AbortController();if(!mutation)scope.controllers.add(controller);
    const changes=mutation?invalidateBusinessReads(path,options.body):null;
    const abort=()=>controller.abort();options.signal?.addEventListener('abort',abort,{once:true});
    if(options.signal?.aborted)controller.abort();
    try {
      let response;
      try {response=await fetch(`${API_BASE_URL}${path}`,{...httpOptions,cache:'no-store',signal:controller.signal,headers:{'Content-Type':'application/json',...(options.headers||{}),...(authToken?{Authorization:`Bearer ${authToken}`}:{})}});}
      catch(error){if(!mutation&&(error.name==='AbortError'||controller.signal.aborted||!scope.active))throw staleRequest();throw new Error('Cannot reach the backend. Check the connection and retry with the same payment details to avoid a duplicate.',{cause:error});}
      const body=await response.json().catch(()=>({}));
      if(!mutation&&(!scope.active||controller.signal.aborted))throw staleRequest();
      if(!response.ok){
        const fallback={400:'The request is invalid. Check the entered details.',401:'Your session is invalid or expired. Sign in again.',403:'You are not authorized to perform this action.',404:'The requested service is unavailable. The backend may need to be updated.',409:'The request conflicts with an existing transaction. Retry with the same details.',429:'Too many requests. Wait briefly before retrying.'}[response.status]||'The backend could not complete the request. Contact the administrator.';
        const message=typeof body.message==='string'&&body.message.trim()?body.message:fallback;
        const error=Object.assign(new Error(`${message} (HTTP ${response.status})`),{status:response.status,validationErrors:body.errors});
        if(scope.active&&authToken&&(response.status===401||response.status===403&&(body.code==='ACCOUNT_INVALIDATED'||message==='Account is disabled or its role has changed.')))clearSession();
        throw error;
      }
      if(scope.active&&options.method==='POST'&&/^\/payments\/\d+\/(void|verify)$/.test(path)){const before=receiptRequests.current.sequence;invalidateReceipts();receiptInvalidated?.(before,receiptRequests.current.sequence);receiptChannel.current?.postMessage({paymentChanged:true});}
      if(mutation){invalidateBusinessReads(path,undefined,changes);if(!scope.active&&typeof window!=='undefined'&&typeof CustomEvent==='function')window.dispatchEvent(new CustomEvent('ywca-saved-after-session',{detail:{path,...changes}}));}
      return body;
    } finally {scope.controllers.delete(controller);options.signal?.removeEventListener('abort',abort);}
  }

  async function loadDashboard(authToken = token, options={}) {
    while(dashboardFlight.current){const result=await dashboardFlight.current;if(!options.operationSaved&&!options.force)return result;}
    if(!sessionRequests.current.active)return false;
    const pending=readDashboard(authToken,options);dashboardFlight.current=pending;
    try{return await pending;}finally{if(dashboardFlight.current===pending)dashboardFlight.current=null;}
  }
  async function readDashboard(authToken = token, {operationSaved=false,background=false,errorGeneration=errorOwner.capture()}={}) {
    if (!authToken) return;
    const owner=errorGeneration,request=readTicket('dashboard'),policyRequest=readTicket('policy');
    const settingsDraft=JSON.stringify(viewContext.current.systemSettingsForm),policyDraft=JSON.stringify(viewContext.current.policyForm),settingsClean=settingsDraft===settingsBaseline.current,policyClean=policyDraft===policyBaseline.current;
    const done=background?()=>{}:asyncState.loading(request,setLoading);
    try {
      const data=await apiRequest('/dashboard',background?{signal:AbortSignal.timeout(8000)}:{},authToken);
      if(!request.current())return;
      setServerClock({ms:Date.parse(data.serverTime),receivedAt:performance.now()});setDashboard(data);
      if(!background&&settingsClean&&settingsDraft===JSON.stringify(viewContext.current.systemSettingsForm)){const form={system_name:data.settings.system_name||'',currency:data.settings.currency||'USD',tax_rate:data.settings.tax_rate||'0.0'};settingsBaseline.current=JSON.stringify(form);setSystemSettingsForm(form);}
      if(await loadClients(authToken,{operationSaved,background,errorGeneration:owner})===false)throw Error('Customer list could not refresh.');
      if(!request.current())return;
      if(policyRequest.current())try {
        const policyData=await apiRequest('/payment-policy',background?{signal:AbortSignal.timeout(8000)}:{},authToken);
        if(request.current()&&policyRequest.current()){
          setPolicy(policyData);
          if(!background&&policyClean&&policyDraft===JSON.stringify(viewContext.current.policyForm)){const form={mode:policyData.policy.mode,deposit_percent:policyData.policy.deposit_percent,deposit_fixed:policyData.policy.deposit_fixed,accepted_methods:(policyData.acceptedMethods||[]).join(', ')};policyBaseline.current=JSON.stringify(form);setPolicyForm(form);}
        }
      }catch(error){if(error.status===401||error.name==='AbortError')return false;}
      if(request.current()&&!operationSaved&&!background)errorOwner.setIfCurrent(owner,'');return true;
    }catch(error){
      if(request.current()&&!background&&error.name!=='AbortError'){
        const message=(operationSaved?'The operation was saved, but the dashboard could not refresh. Refresh data before continuing. ':'')+error.message;
        if(operationSaved)savedWarning(message,owner);else errorOwner.setIfCurrent(owner,message);
      }return false;
    }finally{done();}
  }

  async function loadClients(authToken=token,{operationSaved=false,background=false,errorGeneration=errorOwner.capture()}={}) {
    const owner=errorGeneration,request=readTicket('clients');
    try{const data=await apiRequest('/clients',background?{signal:AbortSignal.timeout(8000)}:{},authToken);if(!request.current())return;setClients(data.clients||[]);setCustomerTypesEnabled(!!data.customerTypesEnabled);return true;}
    catch(error){if(request.current()&&!background&&error.name!=='AbortError'){const message=(operationSaved?'The operation was saved, but customers could not refresh. ':'')+error.message;if(operationSaved)savedWarning(message,owner);else errorOwner.setIfCurrent(owner,message);}return false;}
  }

  async function loadClientDetail(id,refresh=false,{errorGeneration=errorOwner.capture(),operationSaved=false}={}) {
    const owner=errorGeneration;
    if(refresh&&clientSelection.current!==id)return;
    if(!refresh){clientSelection.current=id;setSelectedClient(id);setShowEditClientModal(false);}
    const sequence=++clientRequest.current,request=readTicket('client-detail',refresh?['clientDetail.client.notes']:[]);const done=asyncState.loading(request,setLoading);
    try {const data=await apiRequest(`/clients/${id}`);
      if(!request.current()||sequence!==clientRequest.current||clientSelection.current!==id)return;
      setClientDetail(data);
    } catch(err){if(request.current()&&sequence===clientRequest.current&&err.name!=='AbortError'){if(operationSaved)savedWarning('Customer changes were saved, but details could not refresh. '+err.message,owner);else errorOwner.setIfCurrent(owner,err.message);}}
    finally {done();}
  }
  function openClientEditor(){
    if(!clientDetail||clientSelection.current!==clientDetail.client.id)return;
    const client=clientDetail.client;editTarget.current=client.id;
      setEditClientForm({
        physical_address: client.physical_address || "",
        first_name: client.first_name || "",
        surname: client.surname || "",
        national_id: client.national_id || "",
        contact_number: client.contact_number || client.phone || "",
        nok_name: client.nok_name || "",
        nok_contact: client.nok_contact || "",
        name: client.name,
        email: client.email || "",
        phone: client.phone || "",
        notes: client.notes || ""
      });
    setShowEditClientModal(true);
  }

  async function handleCreateClient() {
    if (registeringCustomer) return;
    setRegisteringCustomer(true);
    const operation=mutationTicket('handleCreateClient',['newClientForm', 'bookingForm', 'customerType', 'companyId']);
    try {
      setError("");operation.claim();
      const duplicate = clients.find(c => newClientForm.national_id.trim() && c.nationalId === newClientForm.national_id.trim());
      if (duplicate) { triggerBookingForClient(duplicate); operation.saved("Existing customer selected by National ID; no duplicate profile created."); return; }
      if (!["first_name", "surname", "national_id", "contact_number", "nok_name", "nok_contact"].every(k => newClientForm[k]?.trim())) throw new Error("Complete all six customer details before registering.");
      if(customerTypesEnabled && customerType==='individual' && !newClientForm.physical_address?.trim()) throw new Error("Enter the individual physical address.");
      const created = await apiRequest("/clients", {
        method: "POST",
        body: JSON.stringify({ ...newClientForm, ...(customerTypesEnabled?{customer_type:"individual"}:{}), reuseExisting: true })
      }); if(!operation.active())return;
      const selected=operation.current();
      operation.saved(selected?(created.reused?"Existing customer selected; no duplicate profile created.":"Customer registered and selected for booking."):(created.reused?"Existing customer matched. Current selection and draft were preserved.":"Customer registered. Current selection and draft were preserved."));
      if(selected){
      setBookingForm((p) => ({ ...p, clientId: created.clientId || "", guestName: created.name || `${newClientForm.first_name} ${newClientForm.surname}`.trim() }));
      setBookingMode("existing");
      setNewClientForm({ physical_address: "", first_name: "", surname: "", national_id: "", contact_number: "", nok_name: "", nok_contact: "", email: "", notes: "" });
      }

      await loadClients(undefined,{operationSaved:true,errorGeneration:operation.owner});
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    } finally { setRegisteringCustomer(false); }
  }

  async function handleUpdateClient(id) {
    if(modalSubmitting.current)return;
    modalSubmitting.current=true;setModalBusy(true);setFormProblem({message:'',fields:{}});

    const operation=mutationTicket('handleUpdateClient'+':'+id,['editClientForm', 'selectedClient', 'showEditClientModal']);
    try {
      if(id!==editTarget.current||id!==clientSelection.current)throw new Error("Select the customer again before editing.");
      setError("");operation.claim();
      await apiRequest(`/clients/${id}`, {
        method: "PUT",
        body: JSON.stringify(Object.fromEntries(Object.entries(editClientForm).filter(([key])=>key!=="name" && key!=="phone" && (key!=="physical_address" || customerTypesEnabled))))
      }); if(!operation.active())return;
      operation.saved("Client details updated successfully.");
      if(operation.current())setShowEditClientModal(false);
      await loadClientDetail(id,true,{operationSaved:true,errorGeneration:operation.owner});
      await loadClients(undefined,{operationSaved:true,errorGeneration:operation.owner});
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      if(operation.current())setFormProblem({message:err.message,fields:fieldsFromError(err)});else operation.fail(err);
    } finally {modalSubmitting.current=false;setModalBusy(false);}
  }

  async function handleSaveClientNotes() {
    const target=clientDetail.client.id;if(notesWrites.current.has(target))return;notesWrites.current.add(target);setNotesRevision(value=>value+1);
    const operation=mutationTicket('handleSaveClientNotes'+':'+target,['selectedClient','clientDetail.client.notes']);
    try {
      setError("");operation.claim();
      await apiRequest(`/clients/${clientDetail.client.id}`, {
        method: "PUT",
        body: JSON.stringify({
          notes: clientDetail.client.notes
        })
      }); if(!operation.active())return;
      operation.saved(operation.current()?"Client notes saved.":"Submitted notes saved. The current draft or selection was preserved.");
      if(operation.current())await loadClientDetail(clientDetail.client.id,true,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    }finally{notesWrites.current.delete(target);if(operation.active())setNotesRevision(value=>value+1);}
  }

  async function handleDeleteClient(id) {
    if (!window.confirm("Are you sure you want to delete this client profile?")) return;
    const operation=mutationTicket('handleDeleteClient'+':'+id,['selectedClient']);
    try {
      setError("");operation.claim();
      await apiRequest(`/clients/${id}`, { method: "DELETE" }); if(!operation.active())return;
      operation.saved("Client profile deleted.");
      if(operation.current()){setSelectedClient(null);setClientDetail(null);}
      await loadClients(undefined,{operationSaved:true,errorGeneration:operation.owner});
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    }
  }

  async function registerCompany() {
    if(registeringCustomer) return;
    setRegisteringCustomer(true);setError('');
    const operation=mutationTicket('registerCompany',['companyForm', 'companyId', 'customerType']);
    try {
      const result=await apiRequest('/clients',{method:'POST',body:JSON.stringify({...companyForm,customer_type:'company',reuseExisting:true})}); if(!operation.active())return;
      const selected=operation.current();if(selected){setCompanyId(String(result.clientId));setCustomerType('company');}await loadClients(undefined,{operationSaved:true,errorGeneration:operation.owner});
      operation.saved(selected?'Paying company selected. Select or register the individual guest below.':'Company registration saved. Current payer and guest selections were preserved.');
    } catch(e) {operation.fail(e);} finally {setRegisteringCustomer(false);}
  }
  function triggerBookingForClient(client) {
    if(client.customerType==='company') {setCustomerType('company');setCompanyId(String(client.id));setInfo('Company selected. Select the occupying individual in reception.');return;}
    setBookingForm(p => ({ ...p, clientId: client.id, guestName: client.name || [client.firstName, client.surname].filter(Boolean).join(" ") }));
    setBookingMode("existing");
    setInfo("Customer selected. Choose an available room and save the booking.");
  }

  function changeInterval(key, value) {
    setBookingForm(p => ({ ...p, roomId: "" }));
    setAvailRooms([]);
    setAvailabilityLoading(true);
    setAvailQuery(p => ({ ...p, [key]: value }));
  }

  async function refreshAvailability({force=false}={}){
    const current=availabilityContext.current;if(!current?.token)return false;
    const signature=JSON.stringify([current.token,current.start,current.end]);
    if(availabilityFlight.current?.signature===signature){const result=await availabilityFlight.current.promise;if(!force||!sessionRequests.current.active)return result;return refreshAvailability();}
    availabilityFlight.current?.controller.abort();
    const controller=new AbortController(),sequence=++availabilitySequence.current;
    const changed=lastAvailabilityInterval.current!==signature;lastAvailabilityInterval.current=signature;
    if(changed){setBookingForm(p=>({...p,roomId:""}));setAvailRooms([]);}
    const start=new Date(current.start),end=new Date(current.end);
    if(!current.start||!current.end||!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start||end-start>365*86400000){setAvailabilityError("Choose a valid check-in and later check-out, no more than 365 days apart.");setAvailabilityLoading(false);return false;}
    setAvailabilityLoading(true);
    const isCurrent=()=>sessionRequests.current.active&&sequence===availabilitySequence.current&&signature===JSON.stringify([availabilityContext.current.token,availabilityContext.current.start,availabilityContext.current.end]);
    let timedOut=false;const deadline=setTimeout(()=>{timedOut=true;controller.abort();},8000);
    const promise=(async()=>{try{
      const data=await apiRequest(`/availability?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`,{signal:controller.signal});
      if(!isCurrent())return false;
      setAvailRooms(data.rooms||[]);setAvailabilityError("");
      setBookingForm(p=>({...p,expectedNights:data.nights,roomId:(data.rooms||[]).some(room=>availabilityKey(room)===p.roomId)?p.roomId:""}));return true;
    }catch(error){if(isCurrent()&&(timedOut||error.name!=='AbortError'))setAvailabilityError(timedOut?'Availability refresh timed out. Check the connection and refresh again.':error.message);return false;}
    finally{clearTimeout(deadline);if(isCurrent())setAvailabilityLoading(false);if(availabilityFlight.current?.sequence===sequence)availabilityFlight.current=null;}})();
    availabilityFlight.current={signature,controller,sequence,promise};return promise;
  }
  useEffect(()=>{const force=lastAvailabilityRevision.current!==availabilityRevision;lastAvailabilityRevision.current=availabilityRevision;if(token&&activeTab==='dashboard')void refreshAvailability({force});},[token,availQuery.start,availQuery.end,availabilityRevision,activeTab]);
  useEffect(()=>()=>availabilityFlight.current?.controller.abort(),[]);
  async function refreshCurrentView({background=false}={}){
    while(viewFlight.current){const result=await viewFlight.current;if(background)return result;}
    const pending=(async()=>{
      if(activeTab==='dashboard'){const [available,data]=await Promise.all([refreshAvailability({force:!background}),loadDashboard(undefined,{background,force:!background})]);return available&&data!==false;}
      if(activeTab==='members')return loadClients(undefined,{background});
      if(activeTab==='admin'){
        if(background&&adminSubTab!=='rooms')return true;
        const result=await loadAdminData(adminSubTab,{background});
        if(adminSubTab==='rooms')return (await loadDashboard(undefined,{background}))!==false&&result!==false;
        return result;
      }
      return loadDashboard(undefined,{background});
    })();viewFlight.current=pending;try{return await pending;}finally{if(viewFlight.current===pending)viewFlight.current=null;}
  }
  useBoundedRefresh({active:!!token&&(['dashboard','payments','members','rooms'].includes(activeTab)||(activeTab==='admin'&&adminSubTab==='rooms')),viewKey:activeTab+adminSubTab,read:()=>refreshCurrentView({background:true})});

  async function loadConfirmation(bookingId) {
    setConfirmCard(null);confirmationTarget.current=Number(bookingId);
    const owner=errorOwner.capture(),request=readTicket('confirmation',[],()=>confirmationTarget.current===Number(bookingId));
    try{const data=await apiRequest(`/bookings/${bookingId}/confirmation`);if(request.current())setConfirmCard(data);}
    catch(error){if(request.current()&&error.name!=='AbortError')errorOwner.setIfCurrent(owner,error.message);}
  }

  function invalidateReceipts(){receiptRequests.current.sequence++;setReceiptView(null);setReceiptPrintView(null);receiptOverlay.current?.removeAttribute('data-print-authorized');}
  async function freshDocument(view){
    const id=view?.receipt?.paymentId;
    if(!id)throw new Error('Look up the receipt again before printing.');
    return apiRequest(view.kind==='acknowledgment'?`/payments/${id}/acknowledgment`:`/receipts/${id}`);
  }
  async function lookupReceipt(keyOverride){
    let owner=errorOwner.capture(),request=null;const sequence=++receiptRequests.current.sequence;
    try{
      setError('');owner=errorOwner.capture();setReceiptView(null);const key=typeof keyOverride==='string'&&keyOverride.trim()?keyOverride.trim():receiptLookup.trim();
      if(!key)throw Error('Enter a receipt number or payment ID.');
      if(typeof keyOverride==='string'){receiptLookupOwner.current=key;setReceiptLookup(key);}
      request=readTicket('receipt-lookup',[],()=>receiptLookupOwner.current===key);
      const data=await apiRequest(`/receipts/${encodeURIComponent(key)}`);
      if(!request.current()||sequence!==receiptRequests.current.sequence)throw staleRequest();setReceiptView(data);
    }catch(error){if(sequence===receiptRequests.current.sequence&&sessionRequests.current.active&&(!request||request.current())&&error.name!=='AbortError')errorOwner.setIfCurrent(owner,error.message);}
  }

  async function printReceipt(){
    let owner=errorOwner.capture();const request=readTicket('receipt-preview',['activeTab','adminSubTab','formModalKey']);
    const sequence=++receiptRequests.current.sequence;
    try {setError('');owner=errorOwner.capture();setReceiptPrintView(null);const data=await freshDocument(receiptView);if(!request.current()||sequence!==receiptRequests.current.sequence)throw staleRequest();setReceiptPrintView(data);}
    catch(error){if(request.current()&&sequence===receiptRequests.current.sequence&&sessionRequests.current.active&&error.name!=='AbortError')errorOwner.setIfCurrent(owner,error.message);}
  }
  async function openAcknowledgment(id){
    const request=readTicket('acknowledgment-preview',['activeTab','adminSubTab','formModalKey']);
    const sequence=++receiptRequests.current.sequence;
    let data;try{data=await apiRequest(`/payments/${id}/acknowledgment`);}catch(error){if(!request.current()||sequence!==receiptRequests.current.sequence)throw staleRequest();throw error;}
    if(!request.current()||sequence!==receiptRequests.current.sequence)throw staleRequest();
    setReceiptPrintView(data);
  }
  function closePrintView(){receiptRequests.current.sequence++;setReceiptPrintView(null);}
  async function printCurrentReceipt(format='a4'){
    if(printSubmitting.current||!receiptPrintView)return;
    printSubmitting.current=true;setPrintingReceipt(true);
    const owner=errorOwner.capture(),request=readTicket('receipt-print');
    const sequence=++receiptRequests.current.sequence;
    try {const data=await freshDocument(receiptPrintView);if(sequence!==receiptRequests.current.sequence||!sessionRequests.current.active)throw staleRequest();
      if(data.kind!=='acknowledgment'&&data.receipt.paymentStatus!=='verified'&&!data.receipt.voidedAt)throw new Error('This payment no longer has a printable verified receipt.');
      flushSync(()=>{setReceiptPrintView(data);setReceiptPaper(format==='thermal-58'||format==='thermal-80'?format:'a4');});const overlay=receiptOverlay.current;if(!overlay)throw staleRequest();
      overlay.setAttribute('data-print-authorized','true');
      try {window.print();}finally{overlay.removeAttribute('data-print-authorized');}
    }catch(error){if(request.current()&&sequence===receiptRequests.current.sequence){setReceiptPrintView(null);if(error.name!=='AbortError')errorOwner.setIfCurrent(owner,'Printing stopped: current payment status could not be confirmed. '+error.message);}}
    finally{printSubmitting.current=false;setPrintingReceipt(false);}
  }

  async function loadFinancialReport() {
    const request=readTicket('financial',['reportFilters']);asyncState.invalidate('balances');
    if(!reportFilters.from||!reportFilters.to){setError('Select a From and To date first.');return;}
    setError('');setFinancialReport(null);const owner=errorOwner.capture();
    try{
      const qs=new URLSearchParams(reportFilters);
      const [financial,income,methods,balances]=await Promise.all([apiRequest(`/admin/reports/financial?${qs}`),apiRequest(`/admin/reports/income-by-period?${qs}`),apiRequest(`/admin/reports/payments-by-method?${qs}`),apiRequest('/admin/reports/outstanding-balances')]);
      if(!request.current())return;
      setFinancialReport({financial,incomeByPeriod:income.incomeByPeriod||[],paymentsByMethod:methods.paymentsByMethod||[],balances:balances.balances||[],outstandingTotal:balances.totalOutstanding,balanceCount:balances.totalEligibleCount,balancePagination:balances.pagination,balanceBooked:balances.totalBooked,balancePaid:balances.totalVerifiedPaid,balanceOverpayment:balances.totalOverpayment});
    }catch(error){if(request.current()&&error.name!=='AbortError')errorOwner.setIfCurrent(owner,error.message);}
  }

  async function loadOutstandingPage(offset){
    if(balancePageBusy)return;const owner=errorOwner.capture(),request=readTicket('balances',['reportFilters']),done=asyncState.loading(request,setBalancePageBusy,'balances');
    try{const data=await apiRequest(`/admin/reports/outstanding-balances?offset=${offset}&limit=100`);if(request.current())setFinancialReport(previous=>previous?{...previous,balances:data.balances,outstandingTotal:data.totalOutstanding,balanceCount:data.totalEligibleCount,balancePagination:data.pagination,balanceBooked:data.totalBooked,balancePaid:data.totalVerifiedPaid,balanceOverpayment:data.totalOverpayment}:previous);}
    catch(error){if(request.current()&&error.name!=='AbortError')errorOwner.setIfCurrent(owner,error.message);}finally{done();}
  }

  async function refreshCustomerFinancials({bookingId,paymentId},errorGeneration){
    const detail=viewContext.current.clientDetail,id=clientSelection.current;
    if(!id||Number(detail?.client?.id)!==Number(id))return;
    const affected=(detail.invoices||[]).some(invoice=>Number(invoice.id)===Number(bookingId)||(invoice.payments||[]).some(payment=>Number(payment.id)===Number(paymentId)));
    if(affected)await loadClientDetail(id,true,{operationSaved:true,errorGeneration});
  }

  async function voidPayment(id) {
    const reason = window.prompt("Void reason (min 5 chars, kept in history):");
    if (!reason || reason.trim().length < 5) { setError("Void cancelled: reason too short."); return; }
    const operation=mutationTicket('voidPayment'+':'+id,[]);
    try {
      await apiRequest(`/payments/${id}/void`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) }); if(!operation.active())return;
      operation.saved("Payment voided. History retained.");
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
      await refreshCustomerFinancials({paymentId:Number(id)},operation.owner);
    } catch (e) { operation.fail(e); }
  }

  async function loadAdminSummary(offset=0){if(!Number.isSafeInteger(offset))offset=0;const owner=errorOwner.capture(),request=readTicket('summary',['summaryStaffFilter']);try{const qs=new URLSearchParams({...(offset?{offset:String(offset)}:{}),...(viewContext.current.summaryStaffFilter?{staffId:viewContext.current.summaryStaffFilter}:{})});const data=await apiRequest('/admin/summary'+(qs.size?'?'+qs:''));if(request.current()){setAdminSummary(data);setSummaryStaffOptions(data.staff||[]);}}catch(error){if(request.current()&&error.name!=='AbortError')errorOwner.setIfCurrent(owner,error.message);}}


  useEffect(() => {
    if (token) {
      Promise.resolve().then(() => loadDashboard(token));
    }
  }, [token]);

  // Load Admin Data on tab switch
  useEffect(() => {
    if (activeTab === "admin" && user?.role === "manager") {
      loadAdminData(adminSubTab);
    }
  }, [activeTab, adminSubTab]);

  async function loadAdminData(tab,{operationSaved=false,background=false,errorGeneration}={}){
    if(!background&&errorGeneration===undefined)setError('');const owner=errorGeneration??errorOwner.capture();
    if(tab==='auditLogs')return loadActivity(0,false,{errorGeneration:owner});
    if(tab==='reports'||tab==='summary')return loadAdminSummary();
    const resource={users:'users',rooms:'room-types',settings:'settings',backups:'backups'}[tab];if(!resource)return;
    const request=readTicket(resource),draft=JSON.stringify(viewContext.current.systemSettingsForm);
    try{
      const route={users:'/admin/users',rooms:'/admin/room-types',settings:'/admin/settings',backups:'/backups'}[tab];
      if(tab==='backups')setProtectedBackupReady(null);
      const data=await apiRequest(route);if(!request.current())return;
      if(tab==='users')setUsersList(data.users);
      if(tab==='rooms')setAdminRoomTypesList(data.roomTypes);
      if(tab==='settings'&&draft===settingsBaseline.current&&draft===JSON.stringify(viewContext.current.systemSettingsForm)){settingsBaseline.current=JSON.stringify(data.settings);setSystemSettingsForm(data.settings);}
      if(tab==='backups'){setBackupsList(data.backups);setProtectedBackupReady(data.protectedStorageReady===true);}
      return true;
    }catch(error){if(request.current()&&!background&&error.name!=='AbortError'){const message=(operationSaved?'The operation was saved, but the list could not refresh. Refresh data before continuing. ':'')+error.message;if(operationSaved)savedWarning(message,owner);else errorOwner.setIfCurrent(owner,message);}return false;}
  }

  async function handleLogin(event) {
    event.preventDefault();
    if(signingIn)return;
    const fields = new FormData(event.currentTarget);
    setSigningIn(true);
    const operation=mutationTicket('handleLogin',[]);
    try {
      setError("");operation.claim();
      const result = await fetch(`${API_BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: String(fields.get("email") || "").trim(),
          password: String(fields.get("password") || ""),
        }),
      }).then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message || "Login failed.");
        return body;
      });
      if(!sessionRequests.current.active)throw staleRequest();
      setShowLoginPassword(false);
      setToken(result.token);
      setUser(result.user);
      setError("");operation.claim();
    } catch (requestError) {
      operation.fail(requestError);
    } finally {setSigningIn(false);}
  }

  async function handleLogout() {
    const operation=mutationTicket('handleLogout',[]);
    try { await apiRequest("/auth/logout",{method:"POST"}); if(!operation.active())return; clearSession(); }
    catch (e) { if(e.status===401) clearSession(); else operation.fail(e); }
  }
  async function changeOwnPassword(event) {
    event.preventDefault();
    const operation=mutationTicket('changeOwnPassword',[]);
    try {
      await apiRequest("/auth/password",{method:"PUT",body:JSON.stringify(passwordChange)}); if(!operation.active())return;
      setPasswordChange({currentPassword:"",password:""}); clearSession();
      operation.saved("Password changed. Sign in again.");
    } catch(e) { operation.fail(e); }
  }
  async function loadActivity(offset=0,download=false,{errorGeneration=errorOwner.capture()}={}){
    const owner=errorGeneration,request=readTicket(download?'audit-download':'audit',['auditFilters']);
    const query=new URLSearchParams(Object.entries(auditFilters).filter(([,value])=>value.trim()));
    try{if(download){const data=await apiRequest('/admin/audit-logs/export?'+query);if(request.current())saveJournalFile(data);return;}
      query.set('offset',String(offset));const data=await apiRequest('/admin/audit-logs?'+query);if(!request.current())return;
      setAuditLogsList(data.logs);setAuditHasMore(data.hasMore);setAuditOffset(offset);
    }catch(error){if(request.current()&&error.name!=='AbortError')errorOwner.setIfCurrent(owner,error.message);}
  }
  useEffect(()=>{
    const saved=event=>{if(!token||!sessionRequests.current.active)return;invalidateBusinessReads(event.detail.path,undefined,event.detail);void loadDashboard(undefined,{background:true,force:true});void refreshAvailability({force:true});};
    window.addEventListener('ywca-saved-after-session',saved);return()=>window.removeEventListener('ywca-saved-after-session',saved);
  },[token]);
  function clearSession() {
    if(!sessionRequests.current.active)return;
    stopRequestScope(sessionRequests.current);receiptRequests.current.sequence++;
    invalidateSession();
  }

  // Dashboard operations
   async function createBooking() {
     if (creatingBooking) return;
     setCreatingBooking(true);
     const operation=mutationTicket('createBooking',['bookingForm', 'availQuery', 'customerType', 'companyId', 'paymentForm']);
    try {
       setError("");operation.claim();
       const roomId = selectedRoom?.id;
       if (!bookingForm.roomId || !Number.isInteger(roomId) || roomId <= 0) {
         throw new Error("Choose an available room first.");
       }
       if (!selectedRoom || availabilityLoading || availabilityError) throw new Error("Select an available room for the current interval.");
       const nights = Number(bookingForm.expectedNights);
       if (!Number.isInteger(nights) || nights < 1 || nights > 365) {
         throw new Error("Nights must be a whole number between 1 and 365.");
       }
       const payload = {
         roomId,
         ...(selectedRoom.bedNumber != null ? {bedNumber:selectedRoom.bedNumber} : {}),
         expectedNights: nights,
         source: bookingForm.source,
         checkInExpectedAt: new Date(availQuery.start).toISOString(),
         checkOutExpectedAt: new Date(availQuery.end).toISOString(),
       };
       const clientId = Number(bookingForm.clientId);
       if (!Number.isInteger(clientId) || clientId <= 0) {
         throw new Error("No customer selected or registered. Register a customer or select an existing member before creating a booking.");
       }
       payload.clientId = clientId;
       if(customerType==='company') {
         if(!companyId) throw new Error('Select or register the paying company.');
         payload.companyId=Number(companyId);
       }

       const r = await apiRequest("/bookings", {
         method: "POST",
         body: JSON.stringify(payload),
       }); if(!operation.active())return;
       const updateDraft=operation.current();
       if(updateDraft){setPaymentForm(p => ({ ...p, bookingId: String(r.bookingId), amount: "", reference: "" }));
       setExceptionForm(p => ({ ...p, bookingId: String(r.bookingId) }));
       setBookingForm(p=>({...p,roomId:""}));}
       operation.saved(`Booking ${r.bookingNumber || ""} created. Record payment in section 4.`);
       if(updateDraft)await loadConfirmation(r.bookingId);
       await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
       setAvailabilityRevision(p => p + 1);
     } catch (requestError) {
       operation.fail(requestError);
     } finally { setCreatingBooking(false); }
   }

  async function markCheckedIn(bookingId, barcode) {
    if (checkingIn) return;
    setCheckingIn(true);
    const operation=mutationTicket('markCheckedIn'+':'+bookingId,['paymentForm']);
    try {
      await apiRequest(`/bookings/${bookingId}/check-in`, { method: "POST", body: JSON.stringify({ barcode }) }); if(!operation.active())return;
      operation.saved("Guest checked in.");
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
      if(operation.current())await loadConfirmation(bookingId);
      setAvailabilityRevision(p => p + 1);
    } catch (requestError) {
      operation.fail(requestError);
      throw requestError;
    } finally { setCheckingIn(false); }
  }

  async function markCheckedOut(bookingId, barcode) {
    const operation=mutationTicket('markCheckedOut'+':'+bookingId,[]);
    try {
      await apiRequest(`/bookings/${bookingId}/check-out`, { method: "POST", body: JSON.stringify({ barcode }) }); if(!operation.active())return;
      operation.saved("Guest checked out.");
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
      if(operation.current()&&Number(viewContext.current.paymentForm?.bookingId)===bookingId)await loadConfirmation(bookingId);
      setAvailabilityRevision(p => p + 1);
    } catch (requestError) {
      operation.fail(requestError);
      throw requestError;
    }
  }

  async function markRoomCleaned(roomId, bedNumber) {
    const operation=mutationTicket('markRoomCleaned'+':'+roomId+':'+(bedNumber ?? ''),[]);
    try {
      await apiRequest(`/rooms/${roomId}/mark-cleaned`, { method: "POST", ...(bedNumber != null ? {body:JSON.stringify({bedNumber})} : {}) }); if(!operation.active())return;
      operation.saved(bedNumber == null ? "Room marked as cleaned." : "Bed marked as cleaned.");
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
      setAvailabilityRevision(p => p + 1);
    } catch (requestError) {
      operation.fail(requestError);
    }
  }

  async function addPayment() {
    if (recordingPayment) return;
    setRecordingPayment(true);
    const operation=mutationTicket('addPayment',['paymentForm']);
    try {
      setError("");operation.claim();
      const bookingId = Number(paymentForm.bookingId);
      if (!Number.isInteger(bookingId) || bookingId <= 0 || !Number.isFinite(Number(paymentForm.amount)) || Number(paymentForm.amount) <= 0 || !/^\d+(?:\.\d{1,2}0*)?$/.test(String(paymentForm.amount).trim())) throw new Error("Select a valid booking and enter a positive payment amount with at most two decimal places.");
      if (["zipit", "bank_transfer"].includes(paymentForm.method) && !paymentForm.reference.trim()) throw new Error("ZIPIT and bank transfer require a payment reference / POP (text).");
      const signature = JSON.stringify({bookingId,amount:Number(paymentForm.amount),method:paymentForm.method,reference:paymentForm.reference.trim()});
      const attempt=await paymentAttemptFor(user.id,signature,()=>crypto.randomUUID());paymentAttempt.current=attempt;

      const res = await apiRequest("/payments", {
        method: "POST",
        body: JSON.stringify({
          bookingId,
          amount: Number(paymentForm.amount),
          method: paymentForm.method,
          reference: paymentForm.reference || undefined,
          idempotencyKey: attempt.key,
        }),
      });
      finishPaymentAttempt(user.id,signature,attempt);if(paymentAttempt.current===attempt)paymentAttempt.current=null;
      if(!operation.active())return;
      const updateDraft=operation.current(),receiptSequence=receiptRequests.current.sequence;
      const expectedPaymentForm={...paymentForm,amount:"",reference:""};
      const followup=updateDraft?readTicket('payment-followup',['activeTab','adminSubTab','formModalKey'],()=>JSON.stringify(viewContext.current.paymentForm)===JSON.stringify(expectedPaymentForm)):null;
      if(updateDraft){setReceiptView(null);setPaymentForm(p => ({ ...p, amount: "", reference: "" }));}
      const paymentStatus=res.voidedAt?'voided':res.status;
      const feedback=paymentStatus==='pending'
        ? `Payment #${res.paymentId} ${res.duplicate?'remains pending':'recorded as pending'} — staff verification required before check-in.`
        : ['verified','rejected','voided'].includes(paymentStatus)
          ? `Payment #${res.paymentId} is already ${paymentStatus}.`
          : `Payment #${res.paymentId} was saved. Refresh payments to confirm its status.`;
      operation.saved(feedback+(res.duplicate?' Retry returned the existing payment; no new payment was recorded.':''));
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
      if(followup?.current())await loadConfirmation(bookingId);
      try {
        if(paymentStatus==='pending'&&followup?.current()&&receiptRequests.current.sequence===receiptSequence)await openAcknowledgment(res.paymentId);
      } catch (error) {
        if(operation.active()&&error.name!=='AbortError')savedWarning(`Payment #${res.paymentId} was saved as pending. Do not record it again. Its acknowledgment could not be loaded: ${error.message}`,operation.owner);
      }
    } catch (requestError) {
      operation.fail(requestError);
    } finally { setRecordingPayment(false); }
  }

  async function verifyPayment(id, status) {
    const operation=mutationTicket('verifyPayment'+':'+id,['paymentForm']);
    try {
      const result = await apiRequest(`/payments/${id}/verify`, { method: "POST", body: JSON.stringify({ status }), receiptInvalidated:operation.receiptInvalidated }); if(!operation.active())return;
      operation.saved(`Payment ${status}.`);
      if (result.receiptNumber&&operation.current()&&operation.receiptCurrent()) await lookupReceipt(result.receiptNumber);
      if (operation.current()&&paymentForm.bookingId) await loadConfirmation(Number(paymentForm.bookingId));
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
      await refreshCustomerFinancials({paymentId:Number(id)},operation.owner);
    } catch (e) { operation.fail(e); }
  }

  async function approveException() {
    const operation=mutationTicket('approveException',['exceptionForm']);
    try {
      await apiRequest(`/bookings/${exceptionForm.bookingId}/credit-exception`, {
        method: "POST",
        body: JSON.stringify({ reason: exceptionForm.reason }),
      }); if(!operation.active())return;
      if(operation.current())setExceptionForm(p => ({ ...p, reason: "" }));
      operation.saved("Credit exception approved and audited.");
      if (operation.current()&&paymentForm.bookingId) await loadConfirmation(Number(paymentForm.bookingId));
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (e) { operation.fail(e); }
  }

  async function savePolicy() {
    const operation=mutationTicket('savePolicy',['policyForm']);const submittedPolicy=JSON.stringify(policyForm);
    try {
      const methods = policyForm.accepted_methods.split(",").map((s) => s.trim()).filter(Boolean);
      const res = await apiRequest("/payment-policy", {
        method: "PUT",
        body: JSON.stringify({
          mode: policyForm.mode,
          deposit_percent: Number(policyForm.deposit_percent),
          deposit_fixed: Number(policyForm.deposit_fixed),
          accepted_methods: methods,
        }),
      }); if(!operation.active())return;
      policyBaseline.current=submittedPolicy;if(operation.current())setPolicy({ policy: res.policy, acceptedMethods: methods });
      operation.saved(res.message);
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (e) { operation.fail(e); }
  }

  // ==========================================
  // USER MANAGEMENT OPERATIONS
  // ==========================================
  async function submitUserForm() {
    if(staffSubmitting.current)return;
    const errors=validateStaff(userForm,userFormMode==="create");
    if(usersList.some(u=>u.id!==userForm.id&&u.email.toLowerCase()===userForm.email.toLowerCase()))errors.email="User with this email already exists.";
    setStaffErrors(errors);setStaffError("");
    if(Object.keys(errors).length)return;
    staffSubmitting.current=true;setSavingStaff(true);
    setError("");
    setInfo("");
    const operation=mutationTicket('submitUserForm',['userForm', 'userFormMode', 'userFormOpen']);
    try {
      if (userFormMode === "create") {
        await apiRequest("/admin/users", {
          method: "POST",
          body: JSON.stringify({
            name: userForm.name,
            email: userForm.email,
            password: userForm.password,
            role: userForm.role,
          }),
        }); if(!operation.active())return;

      } else {
        await apiRequest(`/admin/users/${userForm.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: userForm.name,
            email: userForm.email,
            role: userForm.role,
          }),
        }); if(!operation.active())return;

      }
      if(operation.current()){setUserFormOpen(false);
      setUserForm({ id: null, name: "", email: "", password: "", role: "matron" });}
      await loadAdminData("users",{operationSaved:true,errorGeneration:operation.owner});
      operation.saved(userFormMode==="create"?"User account created successfully.":"User account updated successfully.");
    } catch (err) {
      if(operation.current()){setStaffError(err.message);setStaffErrors(staffErrorFields(err));}else operation.fail(err);
    } finally {staffSubmitting.current=false;setSavingStaff(false);}
  }

  async function deleteUser(id) {
    if (!confirm("Deactivate this user and preserve their history?")) return;
    setError("");
    setInfo("");
    const operation=mutationTicket('deleteUser'+':'+id,[]);
    try {
      await apiRequest(`/admin/users/${id}`, { method: "DELETE" }); if(!operation.active())return;
      operation.saved("User deactivated; history retained.");
      await loadAdminData("users",{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    }
  }

  async function disableUser(id) {
    if (!confirm("Disable this staff member's login?")) return;
    const operation=mutationTicket('disableUser'+':'+id,[]);
    try {
      await apiRequest(`/admin/users/${id}/disable`, { method: "PUT" }); if(!operation.active())return;
      operation.saved("Login disabled.");
      await loadAdminData("users",{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) { operation.fail(err); }
  }

  async function enableUser(id) {
    const operation=mutationTicket('enableUser'+':'+id,[]);
    try {
      await apiRequest(`/admin/users/${id}/enable`, { method: "PUT" }); if(!operation.active())return;
      operation.saved("Login enabled.");
      await loadAdminData("users",{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) { operation.fail(err); }
  }

  async function submitPasswordReset() {
    if(modalSubmitting.current)return;
    modalSubmitting.current=true;setModalBusy(true);setFormProblem({message:'',fields:{}});

    setError("");
    setInfo("");
    const operation=mutationTicket('submitPasswordReset',['passwordResetState']);
    try {
      const password=passwordResetState.password;if(password.length<12||new TextEncoder().encode(password).length>72||password==="ChangeMe123!")throw Object.assign(new Error("Use a non-default password of at least 12 characters and at most 72 UTF-8 bytes."),{validationErrors:{password:{_errors:["Use at least 12 characters and at most 72 UTF-8 bytes."]}}});
      await apiRequest(`/admin/users/${passwordResetState.userId}/reset-password`, {
        method: "PUT",
        body: JSON.stringify({ password: passwordResetState.password }),
      }); if(!operation.active())return;
      operation.saved(`Password reset successfully for ${passwordResetState.email}`);
      if(operation.current())setPasswordResetState({ open: false, userId: null, email: "", password: "" });
    } catch (err) {
      if(operation.current())setFormProblem({message:err.message,fields:fieldsFromError(err)});else operation.fail(err);
    } finally {modalSubmitting.current=false;setModalBusy(false);}
  }

  // ==========================================
  // ROOM TYPE & PRICING OPERATIONS
  // ==========================================
  async function submitRoomTypeForm() {
    if(modalSubmitting.current)return;
    modalSubmitting.current=true;setModalBusy(true);setFormProblem({message:'',fields:{}});

    setError("");
    setInfo("");
    const operation=mutationTicket('submitRoomTypeForm',['roomTypeForm', 'roomTypeFormMode', 'roomTypeFormOpen']);
    try {
      if (roomTypeFormMode === "create") {
        await apiRequest("/admin/room-types", {
          method: "POST",
          body: JSON.stringify({
            name: roomTypeForm.name,
            price: Number(roomTypeForm.price),
          }),
        }); if(!operation.active())return;
        operation.saved("Room type created.");
      } else {
        await apiRequest(`/admin/room-types/${roomTypeForm.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: roomTypeForm.name,
            price: Number(roomTypeForm.price),
          }),
        }); if(!operation.active())return;
        operation.saved("Room type updated.");
      }
      if(operation.current()){setRoomTypeFormOpen(false);
      setRoomTypeForm({ id: null, name: "", price: 0 });}
      await loadAdminData("rooms",{operationSaved:true,errorGeneration:operation.owner});
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      if(operation.current())setFormProblem({message:err.message,fields:fieldsFromError(err)});else operation.fail(err);
    } finally {modalSubmitting.current=false;setModalBusy(false);}
  }

  async function deleteRoomType(id) {
    if (!confirm("Delete this room type profile?")) return;
    setError("");
    setInfo("");
    const operation=mutationTicket('deleteRoomType'+':'+id,[]);
    try {
      await apiRequest(`/admin/room-types/${id}`, { method: "DELETE" }); if(!operation.active())return;
      operation.saved("Room type profile deleted.");
      await loadAdminData("rooms",{operationSaved:true,errorGeneration:operation.owner});
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    }
  }

  // ==========================================
  // ROOM REGISTRATION OPERATIONS
  // ==========================================
  async function submitRoomForm() {
    if(modalSubmitting.current)return;
    modalSubmitting.current=true;setModalBusy(true);setFormProblem({message:'',fields:{}});

    setError("");
    setInfo("");
    setRoomFormError("");
    const operation=mutationTicket('submitRoomForm',['roomForm', 'roomFormMode', 'roomFormOpen']);
    try {
      if (isDormitory(roomForm.bedType) && (roomForm.bedCount == null || roomForm.bedCount === "" || roomForm.bedPrice == null || roomForm.bedPrice === ""))
        throw new Error("Enter the number of beds and nightly price for this dormitory.");
      if (roomFormMode === "create") {
        await apiRequest("/admin/rooms", {
          method: "POST",
          body: JSON.stringify({
            number: roomForm.number,
            bedType: roomForm.bedType,
            status: roomForm.status,
            is_under_maintenance: roomForm.maintenance ? 1 : 0,
            ...(isDormitory(roomForm.bedType) ? {bedCount:Number(roomForm.bedCount),bedPrice:Number(roomForm.bedPrice)} : {}),
          }),
        }); if(!operation.active())return;
        operation.saved("Physical room registered.");
      } else {
        await apiRequest(`/admin/rooms/${roomForm.id}`, {
          method: "PUT",
          body: JSON.stringify({
            number: roomForm.number,
            bedType: roomForm.bedType,
            status: roomForm.status,
            is_under_maintenance: roomForm.maintenance ? 1 : 0,
            ...(isDormitory(roomForm.bedType) ? {bedCount:Number(roomForm.bedCount),bedPrice:Number(roomForm.bedPrice)} : {}),
          }),
        }); if(!operation.active())return;
        operation.saved("Room configuration updated.");
      }
      if(operation.current()){setRoomFormOpen(false);
      setRoomForm({ id: null, number: "", bedType: "", status: "vacant" });}
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
      await loadAdminData("rooms",{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      if(operation.current())setFormProblem({message:err.message,fields:fieldsFromError(err)});else operation.fail(err);
    } finally {modalSubmitting.current=false;setModalBusy(false);}
  }

  async function deleteRoom(id) {
    if (!confirm("Remove this physical room from the system?")) return;
    setError("");
    setInfo("");
    const operation=mutationTicket('deleteRoom'+':'+id,[]);
    try {
      await apiRequest(`/admin/rooms/${id}`, { method: "DELETE" }); if(!operation.active())return;
      operation.saved("Room deleted.");
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    }
  }

  // ==========================================
  // SYSTEM SETTINGS OPERATIONS
  // ==========================================
  async function submitSettings() {
    setError("");
    setInfo("");
    const operation=mutationTicket('submitSettings',['systemSettingsForm']);const submittedSettings=JSON.stringify(systemSettingsForm);
    try {
      await apiRequest("/admin/settings", {
        method: "POST",
        body: JSON.stringify(systemSettingsForm),
      }); if(!operation.active())return;
      settingsBaseline.current=submittedSettings;operation.saved("System configurations updated.");
      await loadDashboard(undefined,{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    }
  }

  // ==========================================
  // DATABASE BACKUP & RESTORE OPERATIONS
  // ==========================================
  async function runBackup() {
    if (!protectedBackupReady || backupBusy) return;
    setError("");
    setInfo("");
    setBackupBusy(true);
    const operation=mutationTicket('runBackup',[]);
    try {
      const result = await apiRequest("/backups/run", { method: "POST" }); if(!operation.active())return;
      operation.saved(`New database backup created: ${result.filename}`);
      await loadAdminData("backups",{operationSaved:true,errorGeneration:operation.owner});
    } catch (err) {
      operation.fail(err);
    } finally {
      setBackupBusy(false);
    }
  }

  const bookingById=Object.fromEntries(bookings.map(b=>[b.id,b]));
  const visibleCustomers=clients.filter(c=>(customerRecordType==='all'||(c.customerType||'individual')===customerRecordType) && [c.name,c.nationalId,c.phone,c.contactNumber].some(value=>String(value||'').toLowerCase().includes(searchClient.toLowerCase())));
  const visiblePayments=dashboard.payments.filter(p=>[p.id,p.bookingId,p.method,p.reference,p.status,p.voidedAt?'voided':'',bookingById[p.bookingId]?.bookingNumber,bookingById[p.bookingId]?.guestName].some(v=>String(v||'').toLowerCase().includes(paymentSearch.toLowerCase())));
  const visibleRooms=rooms.filter(r=>[r.number,r.bedType,r.status,r.maintenance?'maintenance':''].some(v=>String(v||'').toLowerCase().includes(roomSearch.toLowerCase())));
  const receiptLookupPanel=(
               <div className="operations-card">
                 <h3>Receipt Lookup &amp; Reprint</h3>
                 <p className="since-text">Finding or printing never creates a new payment or receipt.</p>
                 <div className="form-group-row">
                   <div className="form-group"><label htmlFor="ui-app-field-1">Receipt number or payment ID</label><input id="ui-app-field-1" placeholder="RCP-2026-000001" value={receiptLookup} onChange={(e) => {receiptLookupOwner.current=e.target.value;setReceiptLookup(e.target.value);}} /></div>
                   <div className="form-group"><label>&nbsp;</label><button type="button" className="btn btn-secondary" onClick={lookupReceipt}>Find Receipt</button></div>
                 </div>
                 {receiptView && (
                   <div>
                     <p><strong>YWCA {receiptView.system}</strong> — Receipt {receiptView.receipt.receiptNumber} — Booking {receiptView.receipt.bookingNumber}</p>
                     <p><strong>Date:</strong> {new Date(receiptView.receipt.issuedAt).toLocaleString("en-GB", {timeZone:"Africa/Harare"})} | <strong>Member:</strong> {receiptView.receipt.firstName ? `${receiptView.receipt.firstName} ${receiptView.receipt.surname || ""}` : receiptView.receipt.clientName}</p>
                     <p><strong>Room:</strong> {receiptView.receipt.roomNumber} | <strong>Amount:</strong> {currencySymbol}{Number(receiptView.receipt.amount).toFixed(2)} | <strong>Method:</strong> {receiptView.receipt.method}</p>
                     <p><strong>Reference:</strong> {receiptView.receipt.reference || "none"} | <strong>Status:</strong> {receiptView.receipt.paymentStatus}{receiptView.receipt.voidedAt ? " (VOIDED)" : ""} | <strong>Cashier:</strong> {receiptView.receipt.cashier || "n/a"}</p>
                     <button type="button" className="btn btn-primary" onClick={printReceipt}>Print Receipt</button>
                   </div>
                 )}
               </div>
  );
  const paymentHistoryPanel=(
             <section className="dashboard-section">
               <div className="section-header">
                 <h2>Payment Transactions</h2>
               </div>
               <label className="search-field" htmlFor="payment-record-search">Search payment records<input id="payment-record-search" placeholder="Booking, guest, method, reference or status" value={paymentSearch} onChange={e=>setPaymentSearch(e.target.value)}/></label>
               <div className="table-responsive">
                 <table className="data-table">
                   <thead>
                     <tr>
                       <th>ID</th><th>Booking</th><th>Amount</th><th>Method</th><th>Status</th><th>Reference</th><th>Date</th><th>Action</th>
                     </tr>
                   </thead>
                   <tbody>
                     {visiblePayments.map((p) => (
                       <tr key={p.id}>
                         <td>#{p.id}</td>
                         <td>{bookingById[p.bookingId]?.bookingNumber || "#"+p.bookingId}<small className="cell-secondary">{bookingById[p.bookingId]?.guestName || "Guest record"}</small></td>
                         <td>{currencySymbol}{p.amount.toFixed(2)}</td>
                         <td>{p.method}</td>
                         <td><span className={`status-pill status-${p.status.replace(" ", "-")}`}>{p.voidedAt ? "voided" : p.status}</span></td>
                         <td>{p.reference || "-"}</td>
                         <td>{formatDateTime(p.paidAt)}</td>
                         <td>
                           {p.status === "pending" && <button type="button" className="btn btn-xs btn-secondary" onClick={async () => { const owner=errorOwner.capture();try { await openAcknowledgment(p.id); } catch (e) {if(e.name!=='AbortError')errorOwner.setIfCurrent(owner,e.message); } }}>Acknowledgment</button>}
                           {p.status === "verified" && (
                             <button type="button" className="btn btn-xs btn-secondary" onClick={() => { setReceiptLookup(String(p.id)); lookupReceipt(String(p.id)); }}>Receipt</button>
                           )}

                           {["manager","matron"].includes(user?.role) && p.status === "pending" && !p.voidedAt && <><button type="button" className="btn btn-xs btn-primary" onClick={()=>verifyPayment(p.id,"verified")}>Verify</button><button type="button" className="btn btn-xs btn-secondary" onClick={()=>verifyPayment(p.id,"rejected")}>Reject</button></>}
                           {user?.role === "manager" && !p.voidedAt && <button type="button" className="btn btn-xs btn-danger" onClick={() => voidPayment(p.id)}>Void</button>}
                         </td>
                       </tr>
                     ))}
                     {visiblePayments.length === 0 && (
                       <tr><td colSpan="8" className="no-records">No payment transactions found.</td></tr>
                     )}
                   </tbody>
                 </table>
               </div>
             </section>
  );
  const viewTitle=activeTab==='dashboard'?'Reception':activeTab==='members'?'Customers':activeTab==='end-of-shift'?'End of Shift':activeTab==='payments'?'Payments':activeTab==='rooms'?'Rooms':({rooms:'Rooms',reports:'Reports',settings:'Settings',users:'Staff accounts',auditLogs:'Activity history',pastel:'Pastel Export',backups:'Backups',summary:'Administration'}[adminSubTab]||'Administration');
  function openAdmin(tab){setAdminSubTab(tab);setActiveTab('admin');}

  if (!token) {
    return (
      <div className="login-page">
        <div className="login-card">
          <div className="login-brand">
            <div className="ywca-wordmark">YWCA <span>Accommodation</span></div>
            <p>Accommodation Management System</p>
          </div>
          <form className="login-form" onSubmit={handleLogin}>
            <h3>Sign In</h3>
            <p>Use the email address registered for your staff account.</p>
            <div className="input-group">
              <label htmlFor="email-input">Email Address</label>
              <input
                id="email-input"
                type="email"
                name="email"
                autoComplete="username"
                required
                placeholder="Your staff email address"
                value={loginForm.email}
                onChange={(event) => setLoginForm((prev) => ({ ...prev, email: event.target.value }))}
              />
            </div>
            <div className="input-group">
              <label htmlFor="password-input">Password</label>
              <input
                id="password-input"
                type={showLoginPassword?"text":"password"}
                name="password"
                autoComplete="current-password"
                minLength={6}
                required
                placeholder="••••••••"
                value={loginForm.password}
                onChange={(event) => setLoginForm((prev) => ({ ...prev, password: event.target.value }))}
              />
            </div>
            <button type="button" className="password-toggle" aria-pressed={showLoginPassword} onClick={()=>setShowLoginPassword(v=>!v)}>{showLoginPassword?"Hide password":"Show password"}</button>
            <button type="submit" className="btn btn-primary btn-block" disabled={signingIn} aria-busy={signingIn}>
              {signingIn?"Signing in…":"Sign In"}
            </button>
            {error && <div className="alert alert-error" role="alert">{error}</div>}
          </form>

        </div>
      </div>
    );
  }

  return (
    <div className="app-container">
      {/* SIDEBAR NAVIGATION */}
      <aside className="app-sidebar">
        <div className="sidebar-brand"><div className="brand-meta"><h1>YWCA</h1><p>Accommodation</p><small>Management System</small></div></div>

        <div className="sidebar-user">
          <div className="avatar">{user?.name ? user.name[0] : "U"}</div>
          <div className="user-details">
            <h3>{user?.name}</h3>
            <span>{user?.role}</span>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Main navigation">
          <p className="nav-caption">WORKSPACE</p>
          <button type="button" aria-label="Reception — Daily Reception" className={`nav-item ${activeTab==='dashboard'?'active':''}`} onClick={()=>setActiveTab('dashboard')}>Reception</button>
          <button type="button" className={`nav-item ${activeTab==='rooms'||activeTab==='admin'&&adminSubTab==='rooms'?'active':''}`} onClick={()=>user?.role==='manager'?openAdmin('rooms'):setActiveTab('rooms')}>Rooms</button>
          <button type="button" aria-label="Customers — Member Records" className={`nav-item ${activeTab==='members'?'active':''}`} onClick={()=>{setActiveTab('members');loadClients();}}>Customers</button>
          <button type="button" className={`nav-item ${activeTab==='payments'?'active':''}`} onClick={()=>setActiveTab('payments')}>Payments</button>
          <button type="button" className={`nav-item ${activeTab==='end-of-shift'?'active':''}`} onClick={()=>setActiveTab('end-of-shift')}>End of Shift</button>
          {user?.role==='manager' && <>
            <button type="button" className={`nav-item ${activeTab==='admin'&&adminSubTab==='reports'?'active':''}`} onClick={()=>openAdmin('reports')}>Reports</button>
            <p className="nav-caption">MANAGEMENT</p>
            <button type="button" aria-label="Administration — Super Administrator" className={`nav-item ${activeTab==='admin'&&!['rooms','reports','settings'].includes(adminSubTab)?'active':''}`} onClick={()=>openAdmin('summary')}>Administration</button>
            <button type="button" className={`nav-item ${activeTab==='admin'&&adminSubTab==='settings'?'active':''}`} onClick={()=>openAdmin('settings')}>Settings</button>
          </>}
        </nav>

        <div className="sidebar-footer">
          <details><summary>Change password</summary><form onSubmit={changeOwnPassword}>
            <label>Current password <input type="password" required autoComplete="current-password" value={passwordChange.currentPassword}
              onChange={e=>setPasswordChange({...passwordChange,currentPassword:e.target.value})}/></label>
            <label>New password <input type="password" required minLength={12} autoComplete="new-password" value={passwordChange.password}
              onChange={e=>setPasswordChange({...passwordChange,password:e.target.value})}/></label>
            <button type="submit">Change password</button>
          </form></details>
          <button type="button" className="btn-logout" onClick={handleLogout}>
             Log Out
          </button>
        </div>
      </aside>

      {/* MAIN CONTAINER */}
      <main className="app-main" id="main-content">
        <div className="app-masthead"><strong>Accommodation Management System</strong><span>{user?.name} · {user?.role}</span></div>
        {/* HEADER */}
        <header className="main-header">
          <div className="header-title-block">
            <span className="page-eyebrow">YWCA ACCOMMODATION</span><h2>{viewTitle}</h2>
            <p className="clock-text"> {now.toLocaleString("en-GB", {timeZone:"Africa/Harare"})}</p>
          </div>
          <div className="header-actions">
            {/* Notification Bell Center */}
            <div className="bell-container">
              <button 
                type="button" 
                className="btn-bell" aria-label="Notifications" aria-expanded={notificationsOpen}
                onClick={() => setNotificationsOpen(!notificationsOpen)}
              >
                Notifications
                {dashboard.notifications?.totalCount > 0 && (
                  <span className="bell-badge">{dashboard.notifications.totalCount}</span>
                )}
              </button>

              {notificationsOpen && (
                <div className="notifications-dropdown">
                  <div className="dropdown-header">
                    <h4>Operations Board</h4>
                    {dashboard.notifications?.totalCount > 0 && (
                      <span className="badge badge-danger">{dashboard.notifications.totalCount} Alert(s)</span>
                    )}
                  </div>
                  <div className="dropdown-body">
                    {dashboard.notifications?.totalCount === 0 ? (
                      <p className="no-notifications"> All systems clear! No pending notifications.</p>
                    ) : (
                      <>
                        {/* 1. TODAY'S ARRIVALS */}
                        {dashboard.notifications?.todayArrivals?.length > 0 && (
                          <div className="notif-category">
                            <h5> Today's Arrivals ({dashboard.notifications.todayArrivals.length})</h5>
                            <ul>
                              {dashboard.notifications.todayArrivals.map((arrival) => (
                                <li key={`arrival-${arrival.id}`} className="notif-item">
                                  <span><strong>{arrival.guestName}</strong> arriving in <strong>Room {arrival.roomNumber}</strong> today.</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* 2. TODAY'S DEPARTURES */}
                        {dashboard.notifications?.todayDepartures?.length > 0 && (
                          <div className="notif-category">
                            <h5> Today's Departures ({dashboard.notifications.todayDepartures.length})</h5>
                            <ul>
                              {dashboard.notifications.todayDepartures.map((dep) => (
                                <li key={`dep-${dep.id}`} className="notif-item">
                                  <span><strong>{dep.guestName}</strong> checkout expected from <strong>Room {dep.roomNumber}</strong>.</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* 3. LATE CHECK-OUTS */}
                        {dashboard.notifications?.lateCheckouts?.length > 0 && (
                          <div className="notif-category critical">
                            <h5> Late Check-outs ({dashboard.notifications.lateCheckouts.length})</h5>
                            <ul>
                              {dashboard.notifications.lateCheckouts.map((late) => (
                                <li key={`late-${late.id}`} className="notif-item">
                                  <span><strong>{late.guestName}</strong> (Room <strong>{late.roomNumber}</strong>) is late! Expected {late.expectedCheckout}.</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* 4. OUTSTANDING PAYMENTS */}
                        {dashboard.notifications?.outstandingPayments?.length > 0 && (
                          <div className="notif-category warning">
                            <h5> Outstanding Payments ({dashboard.notifications.outstandingPayments.length})</h5>
                            <ul>
                              {dashboard.notifications.outstandingPayments.map((p) => (
                                <li key={`p-${p.id}`} className="notif-item">
                                  <span><strong>{p.guestName}</strong> (Room <strong>{p.roomNumber}</strong>) owes <strong>{currencySymbol}{p.balance.toFixed(2)}</strong>.</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* 5. ROOMS AWAITING CLEANING */}
                        {dashboard.notifications?.roomsAwaitingCleaning?.length > 0 && (
                          <div className="notif-category info">
                            <h5> Awaiting Cleaning ({dashboard.notifications.roomsAwaitingCleaning.length})</h5>
                            <ul>
                              {dashboard.notifications.roomsAwaitingCleaning.map((room) => (
                                <li key={`clean-${room.id}`} className="notif-item flex-between">
                                  <span><strong>Room {room.number}</strong> needs cleanup.</span>
                                  <button
                                    type="button"
                                    className="btn btn-success btn-xs"
                                    onClick={() => {
                                      markRoomCleaned(room.id);
                                      setNotificationsOpen(false);
                                    }}
                                  >
                                    Cleaned
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* 6. UPCOMING RESERVATIONS */}
                        {dashboard.notifications?.upcomingReservations?.length > 0 && (
                          <div className="notif-category">
                            <h5> Upcoming Reservations ({dashboard.notifications.upcomingReservations.length})</h5>
                            <ul>
                              {dashboard.notifications.upcomingReservations.map((res) => (
                                <li key={`res-${res.id}`} className="notif-item">
                                  <span><strong>{res.guestName}</strong> arriving {res.checkInExpectedAt.slice(0, 10)} (Room {res.roomNumber}).</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {activeTab !== 'end-of-shift' && <button type="button" className="btn btn-secondary" onClick={()=>refreshCurrentView()}>Refresh data</button>}

          </div>
        </header>

        {/* ALERTS AND LOADING STATE */}
        <div className="alert-container">
          {error && <div className="alert alert-error" role="alert"> {error}</div>}
          {info && <div className="alert alert-info" role="status">ℹ <span>{info}</span></div>}
          {loading && <div className="loading-pill">⏳ Synchronizing with local data server...</div>}
        </div>


        {activeTab === "end-of-shift" && <EndOfShift user={user} apiRequest={apiRequest} currencySymbol={currencySymbol} />}
        {activeTab === "dashboard" && (
          <div className="view-content reception-workflow">
            <section className="operations-card" aria-labelledby="rooms-heading">
              <h2 id="rooms-heading">1. Available rooms</h2>
              <div className="form-group-row">
                <div className="form-group"><label htmlFor="stay-start">Check-in date and time</label><input id="stay-start" type="datetime-local" value={availQuery.start} onChange={e => changeInterval("start", e.target.value)} /></div>
                <div className="form-group"><label htmlFor="stay-end">Check-out date and time</label><input id="stay-end" type="datetime-local" value={availQuery.end} onChange={e => changeInterval("end", e.target.value)} /></div>
              </div>
              <p className="since-text">Each started 24-hour period is charged as one night. Availability includes room readiness, maintenance and existing reservations.</p>
              {availabilityLoading && <p role="status">Checking availability…</p>}
              {availabilityError && <p className="workflow-error" role="alert">{availabilityError}</p>}
              {!availabilityLoading && !availabilityError && !availRooms.length && <p>No rooms available for this interval.</p>}
              <div className="table-responsive"><table className="data-table available-table"><thead><tr><th>Room / type</th><th>Rate</th><th>Total</th><th><span className="sr-only">Select room</span></th></tr></thead><tbody>
                {availRooms.map(room=><tr key={availabilityKey(room)} className={availabilityKey(room)===bookingForm.roomId?'room-selected':''}><td><strong>Room {room.number}{bedLabel(room)}</strong><small className="cell-secondary">{room.bedType}</small><span className="status-pill status-vacant">Ready</span></td><td>{currencySymbol}{Number(room.price).toFixed(2)}<small className="cell-secondary">per night</small></td><td>{currencySymbol}{Number(room.total).toFixed(2)}</td><td><button type="button" className="btn btn-secondary btn-xs" aria-label={'Select room '+room.number+bedLabel(room)} aria-pressed={availabilityKey(room)===bookingForm.roomId} onClick={()=>setBookingForm(p=>({...p,roomId:availabilityKey(room)}))}>{availabilityKey(room)===bookingForm.roomId?'Selected':'Select'}</button></td></tr>)}
              </tbody></table></div>
            </section>
            <section className="operations-card" aria-labelledby="customer-heading">
              <h2 id="customer-heading">2. Capture customer details</h2>
              {customerTypesEnabled && <>
                <div className="form-group"><label htmlFor="customer-type">Customer type</label><select id="customer-type" value={customerType} onChange={e=>setCustomerType(e.target.value)}><option value="individual">Walk-in Individual</option><option value="company">Company</option></select></div>
                {customerType==='company' && <fieldset><legend>Paying company</legend>
                  <label htmlFor="paying-company">Existing company</label><select id="paying-company" value={companyId} onChange={e=>setCompanyId(e.target.value)}><option value="">Register a company below</option>{clients.filter(c=>c.customerType==='company').map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  {companyId ? <p>Company selected. Each booking requires its own individual guest below.</p> : <>
                    {Object.entries({company_name:'Company name',contact_number:"Contact person's phone number",vat_number:'VAT number',tin_number:'TIN number',physical_address:'Company physical address'}).map(([key,label])=><div className="form-group" key={key}><label htmlFor={'company-'+key}>{label}</label><input id={'company-'+key} value={companyForm[key]} maxLength={key==='physical_address'?300:120} onChange={e=>setCompanyForm(p=>({...p,[key]:e.target.value}))}/></div>)}
                    <button type="button" className="btn btn-primary" disabled={registeringCustomer} onClick={registerCompany}>Register company</button>
                  </>}
                </fieldset>}
                <h3>{customerType==='company'?'Individual guest occupying the room':'Walk-in individual'}</h3>
              </>}
              <div className="form-group"><label htmlFor="customer-search">Search existing customers by name, ID or contact</label><input id="customer-search" value={searchClient} onChange={e => setSearchClient(e.target.value)} /></div>
              <div className="form-group"><label htmlFor="existing-customer">Existing customer</label><select id="existing-customer" value={bookingForm.clientId} onChange={e => {
                const customer = clients.find(c => String(c.id) === e.target.value);
                if (customer) triggerBookingForClient(customer);
                else { setBookingForm(p => ({ ...p, clientId: "", guestName: "" })); setBookingMode("new"); }
              }}><option value="">Register a new customer below</option>{clients.filter(c => c.customerType!=="company" && (c.id === Number(bookingForm.clientId) || [c.name, c.nationalId, c.contactNumber, c.phone].some(v => String(v || "").toLowerCase().includes(searchClient.toLowerCase())))).map(c => <option key={c.id} value={c.id}>{c.name}{c.nationalId ? " — " + c.nationalId : ""}</option>)}</select></div>
              {bookingMode === "existing" && bookingForm.clientId ? <div className="selected-customer"><strong>Selected: {bookingForm.guestName}</strong><p>Registered details will be used for this booking.</p><button type="button" className="btn btn-secondary" onClick={() => { setBookingForm(p => ({ ...p, clientId: "", guestName: "" })); setBookingMode("new"); }}>Choose another customer</button></div> : <>
              <div className="form-group-row">
                <div className="form-group"><label htmlFor="new-first_name">First name</label><input id="new-first_name" value={newClientForm.first_name} onChange={(e) => setNewClientForm((p) => ({ ...p, first_name: e.target.value }))} /></div>
                <div className="form-group"><label htmlFor="new-surname">Surname</label><input id="new-surname" value={newClientForm.surname} onChange={(e) => setNewClientForm((p) => ({ ...p, surname: e.target.value }))} /></div>
              </div>
              <div className="form-group-row">
                <div className="form-group"><label htmlFor="new-national_id">National ID</label><input id="new-national_id" value={newClientForm.national_id} onChange={(e) => setNewClientForm((p) => ({ ...p, national_id: e.target.value }))} /></div>
                <div className="form-group"><label htmlFor="new-contact_number">Contact number</label><input id="new-contact_number" value={newClientForm.contact_number} onChange={(e) => setNewClientForm((p) => ({ ...p, contact_number: e.target.value }))} /></div>
              </div>
              <div className="form-group-row">
                <div className="form-group"><label htmlFor="new-nok_name">Next-of-kin name</label><input id="new-nok_name" value={newClientForm.nok_name} onChange={(e) => setNewClientForm((p) => ({ ...p, nok_name: e.target.value }))} /></div>
                <div className="form-group"><label htmlFor="new-nok_contact">Next-of-kin contact</label><input id="new-nok_contact" value={newClientForm.nok_contact} onChange={(e) => setNewClientForm((p) => ({ ...p, nok_contact: e.target.value }))} /></div>
              </div>

                {customerTypesEnabled && <div className="form-group"><label htmlFor="new-physical-address">Physical address{customerType==='company'?' (optional for company guest)':''}</label><input id="new-physical-address" value={newClientForm.physical_address||''} maxLength={300} onChange={e=>setNewClientForm(p=>({...p,physical_address:e.target.value}))}/></div>}
                <button type="button" className="btn btn-primary" disabled={registeringCustomer} onClick={handleCreateClient}>{registeringCustomer ? "Registering…" : "Register customer"}</button>
              </>}
            </section>
            <section className="operations-card" aria-labelledby="booking-heading">
              <h2 id="booking-heading">3. Book a room</h2>
              {customerType==='company' && <p><strong>Paying company:</strong> {clients.find(c=>String(c.id)===String(companyId))?.name||'Select a company above.'}</p>}
              <p><strong>Customer:</strong> {bookingForm.guestName || "Select or register a customer above."}</p>
              <p><strong>Room:</strong> {selectedRoom ? "Room " + selectedRoom.number + bedLabel(selectedRoom) + " — " + selectedRoom.bedType : "Select an available room above."}</p>
              <p><strong>Check-in:</strong> {formatDateTime(availQuery.start)} · <strong>Check-out:</strong> {formatDateTime(availQuery.end)}</p>
              {selectedRoom && <p>Rate: {currencySymbol}{Number(selectedRoom.price).toFixed(2)} / night · Duration: {((new Date(availQuery.end) - new Date(availQuery.start)) / 3600000).toFixed(1)} hours · {billableNights} billable night(s) · <strong>Total: {currencySymbol}{Number(selectedRoom.total).toFixed(2)}</strong></p>}
              <button type="button" className="btn btn-primary" disabled={creatingBooking || availabilityLoading || !!availabilityError} onClick={createBooking}>{creatingBooking ? "Saving…" : "Save booking"}</button>
              {confirmCard && <div className="booking-summary"><strong>Booking {confirmCard.bookingNumber} — {confirmCard.status}</strong><p>{confirmCard.clientName} · Room {confirmCard.roomNumber}</p><p>{formatDateTime(confirmCard.start)} to {formatDateTime(confirmCard.checkoutDate)}</p><p>Total: {currencySymbol}{Number(confirmCard.total).toFixed(2)} · Required verified payment: {currencySymbol}{Number(confirmCard.required).toFixed(2)} · Verified: {currencySymbol}{Number(confirmCard.paid).toFixed(2)} · Balance: {currencySymbol}{Number(confirmCard.balance).toFixed(2)}</p></div>}
              {dashboard.bookingManagementReady && <BookingManagement userRole={user.role} bookings={bookings} rooms={rooms} apiRequest={apiRequest}
                money={value => currencySymbol + Number(value).toFixed(2)} dateLabel={formatDateTime} localDateTime={localDateTime}
                captureErrorGeneration={errorOwner.capture}
                onChanged={async (id,mode,message,errorGeneration) => {
                  if(!sessionRequests.current.active)return;
                  if(message)savedInfo(message);
                  if(Number(confirmationTarget.current)===id){confirmationTarget.current=null;asyncState.invalidate('confirmation');}setConfirmCard(current=>Number(current?.id)===id?null:current);
                  setAvailabilityRevision(value => value + 1);
                  setPaymentForm(form => Number(form.bookingId) === id ? {...form,bookingId:"",amount:""} : form);
                  await loadDashboard(undefined,{operationSaved:true,errorGeneration});
                  await refreshCustomerFinancials({bookingId:id},errorGeneration);
                }} />}
            </section>
            <section className="operations-card" aria-labelledby="payment-heading">
              <h2 id="payment-heading">4. Record payment and print acknowledgment / receipt</h2>
              <div className="operations-grid">
               {/* RECORD PAYMENT */}
               <div className="operations-card">
                 <h3>Record Payment</h3>
                 <div className="form-group">
                   <label htmlFor="payment-booking">Select Guest Booking</label>
                   <select
                     id="payment-booking"
                     value={paymentForm.bookingId}
                     onChange={event => {
                       const id = event.target.value;
                       setPaymentForm(p => ({ ...p, bookingId: id, amount: "", reference: "" }));
                       setExceptionForm(p => ({ ...p, bookingId: id }));
                       setReceiptView(null);
                       if (id) loadConfirmation(Number(id)); else {confirmationTarget.current=null;asyncState.invalidate('confirmation');setConfirmCard(null);}
                     }}
                   >
                     <option value="">-- Select Active Booking --</option>
                     {bookings.filter((b) => b.status === "expected" || b.status === "checked-in").map((booking) => (
                       <option key={booking.id} value={booking.id}>
                         {booking.bookingNumber || `#${booking.id}`} - {booking.guestName} (Room {roomById[booking.roomId]?.number ?? "N/A"}{bedLabel(booking)})
                       </option>
                     ))}
                   </select>
                 </div>
                 <div className="form-group-row">
                   <div className="form-group">
                     <label htmlFor="payment-amount">Amount ({currencySymbol})</label>
                     <input
                       id="payment-amount"
                       type="number"
                       min="0.01"
                       step="0.01"
                       placeholder="0.00"
                       value={paymentForm.amount}
                       onChange={(event) => setPaymentForm((prev) => ({ ...prev, amount: event.target.value }))}
                     />
                   </div>
                   <div className="form-group">
                     <label htmlFor="payment-method">Payment Method</label>
                     <select
                       id="payment-method"
                       value={paymentForm.method}
                       onChange={(event) => setPaymentForm((prev) => ({ ...prev, method: event.target.value }))}
                     >
                       {(policy.receptionMethods || ["cash", "zipit", "bank_transfer"]).map((m) => (
                         <option key={m} value={m}>{({ cash: "Cash", zipit: "ZIPIT", bank_transfer: "Bank transfer" })[m] || m}</option>
                       ))}
                     </select>
                   </div>
                 </div>
                 <div className="form-group">
                   <label htmlFor="payment-ref">Reference / POP {paymentForm.method === "cash" ? "(optional)" : "(required, text only)"}</label>
                   <input maxLength={80} required={paymentForm.method !== "cash"} id="payment-ref" placeholder="Receipt / txn ref" value={paymentForm.reference} onChange={(e) => setPaymentForm((p) => ({ ...p, reference: e.target.value }))} />
                 </div>
                 <p className="since-text">Policy: {policy.policy.mode === "deposit" ? `deposit ${policy.policy.deposit_fixed > 0 ? currencySymbol + policy.policy.deposit_fixed : policy.policy.deposit_percent + "%"}` : "full payment"} verified before check-in. New payments enter as pending.</p>
                 <button type="button" className="btn btn-primary btn-block" disabled={recordingPayment} onClick={addPayment}>
                   Record Payment Transaction
                 </button>
               </div>


               {/* RECEIPT LOOKUP */}
               {receiptLookupPanel}

              </div>
              <details><summary>Financial history</summary>             {/* PAYMENT HISTORY TABLE */}
             {paymentHistoryPanel}
</details>
            </section>
            <section className="operations-card" aria-labelledby="checkin-heading">
              <h2 id="checkin-heading">5. Verify payment and check in</h2>
             {/* PENDING PAYMENTS + CREDIT EXCEPTION + POLICY */}
             <div className="operations-grid">
               <div className="operations-card">
                 <h3>Verify Payments (Manager / Matron)</h3>
                 {!["manager","matron"].includes(user?.role) && <p className="since-text">Authorized staff login required to verify.</p>}
                 <div className="table-responsive">
                   <table className="data-table">
                     <thead><tr><th>ID</th><th>Booking</th><th>Amount</th><th>Method / reference</th><th>Status</th><th>Action</th></tr></thead>
                     <tbody>
                       {dashboard.payments.filter((p) => p.status === "pending" && p.bookingId === Number(paymentForm.bookingId)).map((p) => (
                         <tr key={p.id}>
                           <td>#{p.id}</td><td>#{p.bookingId}</td><td>{currencySymbol}{p.amount.toFixed(2)}</td>
                           <td>{p.method}<br />{p.reference || "No reference"}</td><td>{p.status}</td>
                           <td>
                             {["manager","matron"].includes(user?.role) ? (
                               <span style={{ display: "flex", gap: 6 }}>
                                 <button type="button" className="btn btn-xs btn-primary" onClick={() => verifyPayment(p.id, "verified")}>Verify</button>
                                 <button type="button" className="btn btn-xs btn-danger" onClick={() => verifyPayment(p.id, "rejected")}>Reject</button>
                               </span>
                             ) : "—"}
                           </td>
                         </tr>
                       ))}
                       {dashboard.payments.filter((p) => p.status === "pending" && p.bookingId === Number(paymentForm.bookingId)).length === 0 && (
                         <tr><td colSpan="6" className="no-records">No pending payments.</td></tr>
                       )}
                     </tbody>
                   </table>
                 </div>
               </div>
               <div className="operations-card">
                 <h3>Credit Exception (manager)</h3>
                 {user?.role !== "manager" && <p className="since-text">Manager login required.</p>}
                 <div className="form-group">
                   <label htmlFor="ui-app-field-2">Booking</label>
                   <select id="ui-app-field-2" value={exceptionForm.bookingId} onChange={(e) => setExceptionForm((p) => ({ ...p, bookingId: e.target.value }))}>
                     <option value="">-- Select --</option>
                     {bookings.filter((b) => b.status === "expected" && !b.hasException).map((b) => (
                       <option key={b.id} value={b.id}>{b.bookingNumber || `#${b.id}`} — {b.guestName} (verified {currencySymbol}{(b.verifiedPaid || 0).toFixed(2)} / req {currencySymbol}{(b.requiredAmount || 0).toFixed(2)})</option>
                     ))}
                   </select>
                 </div>
                 <div className="form-group">
                   <label htmlFor="ui-app-field-3">Reason</label>
                   <input id="ui-app-field-3" placeholder="Min 5 chars" value={exceptionForm.reason} onChange={(e) => setExceptionForm((p) => ({ ...p, reason: e.target.value }))} />
                 </div>
                 <button type="button" className="btn btn-primary btn-block" onClick={approveException} disabled={user?.role !== "manager"}>Approve Exception</button>
               </div>
             </div>


              <p><strong>Selected booking:</strong> {currentBooking?.bookingNumber || "Select a booking in section 4."}</p>
              <p>Verified: {currencySymbol}{Number(currentBooking?.verifiedPaid || 0).toFixed(2)} / Required: {currencySymbol}{Number(currentBooking?.requiredAmount || 0).toFixed(2)}{currentBooking?.hasException ? " · Authorized credit exception" : ""}</p>
              <button type="button" className="btn btn-primary" disabled={!canCheckIn || checkingIn} onClick={() => setScanTarget({ bookingId: Number(paymentForm.bookingId), direction: "in", roomNumber: roomById[currentBooking.roomId]?.number, bedNumber:currentBooking.bedNumber, guestName: currentBooking.guestName })}>{checkingIn ? "Checking in…" : "Check in selected booking"}</button>
              {currentBooking && !canCheckIn && <p className="since-text">{currentBooking.status !== "expected" ? "This booking is " + currentBooking.status + "." : !admission.allowed ? admission.message : "Verified payment requirement must be met, or a manager must approve a credit exception."}</p>}
              <details><summary>Current stays and room readiness</summary><div className="operations-grid">
                {bookings.filter(b => b.status === "checked-in").map(b => <div className="operations-card" key={b.id}><p>{b.bookingNumber} · {b.guestName} · Room {roomById[b.roomId]?.number}{bedLabel(b)}</p><button type="button" className="btn btn-secondary" onClick={() => setScanTarget({ bookingId: b.id, direction: "out", roomNumber: roomById[b.roomId]?.number, bedNumber:b.bedNumber, guestName: b.guestName })}>Check out</button></div>)}
                {rooms.filter(r => r.beds?.some(bed => bed.status === "cleaning") && r.isClean).map(room =>
                  <div className="operations-card" key={room.id}><p>Room {room.number}</p><BedStatusList room={room} onClean={markRoomCleaned}/></div>)}
                {rooms.filter(r => !r.isClean).map(r => <div className="operations-card" key={r.id}><p>Room {r.number} — awaiting cleaning</p><button type="button" className="btn btn-secondary" onClick={() => markRoomCleaned(r.id)}>Mark cleaned</button></div>)}
              </div></details>
            </section>
          </div>
        )}
        {activeTab==='payments' && <div className="view-content payments-page"><div className="section-header"><p>Search transactions, verify payments and retrieve existing receipts.</p><button type="button" className="btn btn-primary" onClick={()=>{setActiveTab('dashboard');requestAnimationFrame(()=>document.getElementById('payment-heading')?.scrollIntoView({block:'start'}));}}>Record a payment</button></div>{paymentHistoryPanel}{receiptLookupPanel}</div>}
        {activeTab==='rooms' && <div className="view-content"><section className="operations-card"><h2>Room directory</h2><p>Booking and housekeeping actions determine room readiness.</p><label className="search-field" htmlFor="staff-room-search">Search rooms<input id="staff-room-search" placeholder="Room, type or status" value={roomSearch} onChange={e=>setRoomSearch(e.target.value)}/></label><div className="table-responsive"><table className="data-table"><thead><tr><th>Room</th><th>Type</th><th>Status</th><th>Readiness</th><th>Actions</th></tr></thead><tbody>{visibleRooms.map(room=><tr key={room.id}><td><strong>Room {room.number}</strong></td><td>{room.bedType}</td><td><span className={'status-pill status-'+room.status.replaceAll(' ','-')}>{room.status}</span></td><td>{room.maintenance?'Under maintenance':room.isClean?'Clean':'Awaiting cleaning'}<BedStatusList room={room} onClean={markRoomCleaned}/></td><td>{!room.isClean && <button type="button" className="btn btn-secondary btn-xs" onClick={()=>markRoomCleaned(room.id)}>Mark cleaned</button>}</td></tr>)}{!visibleRooms.length&&<tr><td colSpan="5">No rooms match your search.</td></tr>}</tbody></table></div></section></div>}
        {/* VIEW: CLIENT PROFILES */}
         {activeTab === "members" && (
          <div className="view-content">
            <div className="section-header">
              <h2>Customer records</h2><p>Individuals and company payers. Existing booking relationships are retained.</p>

            </div>

            <div className="clients-layout">
              {/* Left Column: Clients List */}
              <div className="clients-list-card">
                <label className="search-box" htmlFor="record-customer-search"><span>Search customers</span>
                  <input
                    type="text"
                    id="record-customer-search" placeholder="Name, national ID or phone"
                    value={searchClient}
                    onChange={(e) => setSearchClient(e.target.value)}
                  />
                </label>
                <label className="record-type-filter" htmlFor="record-type">Customer type<select aria-label="Customer type" id="record-type" value={customerRecordType} onChange={e=>setCustomerRecordType(e.target.value)}><option value="all">All customers</option><option value="individual">Individuals</option><option value="company">Companies</option></select></label>

                <div className="clients-list-wrapper table-responsive"><table className="data-table"><thead><tr><th>Name</th><th>Type</th><th>National ID</th><th>Contact</th><th>Actions</th></tr></thead><tbody>
                  {visibleCustomers.map(c=><tr key={c.id} className={`client-list-item ${selectedClient===c.id?'active':''}`} onClick={()=>loadClientDetail(c.id)}><td><strong>{c.name}</strong>{c.email&&<small className="cell-secondary">{c.email}</small>}</td><td><span className="badge badge-secondary">{c.customerType==='company'?'Company':'Individual'}</span></td><td>{c.nationalId||'—'}</td><td>{c.contactNumber||c.phone||'—'}</td><td><button type="button" className="btn btn-xs btn-secondary" aria-label={'View '+c.name} onClick={e=>{e.stopPropagation();loadClientDetail(c.id);}}>View</button></td></tr>)}
                  {!visibleCustomers.length&&<tr><td colSpan="5" className="no-records">No customers match your search.</td></tr>}
                </tbody></table></div>
              </div>

              {/* Right Column: Client Detail Dashboard */}
              <div className="client-detail-pane">
                {clientDetail && selectedClient === clientDetail.client.id ? (
                  <div className="client-detail-card">
                    <div className="client-detail-header">
                      <div className="client-header-title">
                        <h3>{clientDetail.client.name}</h3>
                        <p className="since-text">Registered on: {new Date(clientDetail.client.createdAt).toLocaleDateString("en-GB", {timeZone:"Africa/Harare"})}</p>
                      </div>
                      <div className="client-header-actions">

                        <button disabled={clientDetail.client.customer_type==='company'}
                          type="button" 
                          className="btn btn-secondary btn-sm"
                          onClick={openClientEditor}
                        >
                           Edit Profile
                        </button>
                        {user?.role === "manager" && (
                          <button 
                            type="button" 
                            className="btn btn-danger btn-sm"
                            onClick={() => handleDeleteClient(clientDetail.client.id)}
                          >
                             Delete
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Stats strip */}
                    <div className="client-stats-row">
                      <div className="c-stat-box">
                        <span className="c-stat-val">{clientDetail.stats.visitsCount}</span>
                        <span className="c-stat-lbl">Total Visits</span>
                      </div>
                      <div className="c-stat-box">
                        <span className="c-stat-val">{clientDetail.stats.roomsStayed.length || 0}</span>
                        <span className="c-stat-lbl">Rooms Stayed</span>
                      </div>
                      <div className="c-stat-box highlight-danger">
                        <span className="c-stat-val">{currencySymbol}{clientDetail.stats.outstandingBalance.toFixed(2)}</span>
                        <span className="c-stat-lbl">Outstanding Balance</span><small>Active bookings</small>{Number(clientDetail.stats.closedOutstandingBalance||0)>0&&<small>Closed-stay unpaid balance: {currencySymbol}{Number(clientDetail.stats.closedOutstandingBalance).toFixed(2)} (retained in history)</small>}
                      </div>
                    </div>

                    {/* Contact & Notes split */}
                    <div className="client-info-grid">
                      <div className="info-block">
                        <h4>Contact Information</h4>
                        <p><strong>Email:</strong> {clientDetail.client.email || "Not Provided"}</p>
                        <p><strong>Phone:</strong> {clientDetail.client.phone || "Not Provided"}</p>
                        <p><strong>Rooms Stayed In:</strong> {clientDetail.stats.roomsStayed.join(", ") || "None"}</p><p><strong>Physical address:</strong> {clientDetail.client.physical_address||'Not provided'}</p>
                        {clientDetail.client.customer_type==='company'?<><p><strong>VAT:</strong> {clientDetail.client.vat_number||'Not provided'} · <strong>TIN:</strong> {clientDetail.client.tin_number||'Not provided'}</p><p>Company details are read-only. Reuse this company when booking additional guests.</p></>:<><p><strong>National ID:</strong> {clientDetail.client.national_id||'Not provided'}</p><p><strong>Next of kin:</strong> {clientDetail.client.nok_name||'Not provided'}</p><p><strong>Next-of-kin contact:</strong> {clientDetail.client.nok_contact||'Not provided'}</p></>}
                      </div>
                      <div className="notes-block">
                        <h4>Internal Reception Notes</h4>
                        <textarea
                          readOnly={clientDetail.client.customer_type==='company'} placeholder="Add comments about preferences, allergies, late flags..."
                          value={clientDetail.client.notes || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            setClientDetail((prev) => ({
                              ...prev,
                              client: { ...prev.client, notes: val }
                            }));
                          }}
                        />
                        <button 
                          type="button" 
                          className="btn btn-success btn-xs"
                          style={{ marginTop: "8px" }}
                          disabled={clientDetail.client.customer_type==='company'||notesWrites.current.has(clientDetail.client.id)} onClick={handleSaveClientNotes}
                        >
                           Save Notes
                        </button>
                      </div>
                    </div>

                    {/* Invoices and Stays History */}
                    <div className="client-history-section">
                      <h4>Bookings & payment history ({clientDetail.invoices.length})</h4>
                      <div className="invoice-cards-list">
                        {clientDetail.invoices.map((inv) => (
                          <div key={`inv-${inv.id}`} className="invoice-card">
                            <div className="invoice-card-header">
                              <span className="inv-title">Invoice #{inv.id}</span>
                              <span className={`status-pill status-${inv.status.replace(" ", "-")}`}>{inv.status}</span>
                            </div>
                            <div className="invoice-card-body">
                              <div className="inv-grid">
                                <div><strong>Room Number:</strong> {inv.roomNumber} ({inv.roomType})</div>
                                {clientDetail.client.customer_type==='company'&&<p><strong>Individual guest:</strong> {bookingById[inv.id]?.guestName||'See linked booking'}</p>}<div><strong>Length of Stay:</strong> {inv.expectedNights} Nights @ {currencySymbol}{inv.roomPrice}/night</div>
                                <div><strong>Invoice Date:</strong> {inv.checkInExpectedAt.slice(0, 10)}</div>
                              </div>
                              
                              <div className="invoice-price-breakdown">
                                <div className="inv-price-row">
                                  <span>Room Charge:</span>
                                  <span>{currencySymbol}{inv.totalCost.toFixed(2)}</span>
                                </div>
                                <div className="inv-price-row text-success">
                                  <span>Total Paid:</span>
                                  <span>-{currencySymbol}{inv.totalPaid.toFixed(2)}</span>
                                </div>
                                <div className="inv-price-row inv-total-row">
                                  <span>Balance Due:</span>
                                  <span className={inv.balance > 0 ? "text-danger" : ""}>
                                    {currencySymbol}{inv.balance.toFixed(2)}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        ))}
                        {clientDetail.invoices.length === 0 && (
                          <p className="no-records">No stay invoices logged for this client.</p>
                        )}
                      </div>
                    </div>

                    {/* Payments / Receipts History */}
                    <div className="client-history-section">
                      <h4>Payment History ({clientDetail.receipts.length})</h4>
                      <div className="table-responsive">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Receipt / status</th>
                              <th>Stay ID</th>
                              <th>Room</th>
                              <th>Paid At</th>
                              <th>Method</th>
                              <th>Amount</th>
                            </tr>
                          </thead>
                          <tbody>
                            {clientDetail.receipts.map((rec) => (
                              <tr key={`rec-${rec.id}`}>
                                <td>{rec.receiptNumber || "No official receipt"} — {rec.status}{rec.voidedAt ? " (VOIDED)" : ""}</td>
                                <td>#{rec.bookingId}</td>
                                <td>Room {rec.roomNumber}</td>
                                <td>{new Date(rec.paidAt).toLocaleDateString("en-GB", {timeZone:"Africa/Harare"})}</td>
                                <td><span className="badge badge-secondary">{rec.method}</span></td>
                                <td><strong className="text-success">{currencySymbol}{rec.amount.toFixed(2)}</strong></td>
                              </tr>
                            ))}
                            {clientDetail.receipts.length === 0 && (
                              <tr>
                                <td colSpan="6" className="no-records">No payment receipts issued.</td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                  </div>
                ) : (
                  <div className="client-detail-placeholder">
                    <span> Select a client from the list to view profile, bookings, invoices, and receipts.</span>
                  </div>
                )}
              </div>
            </div>

            {showEditClientModal && (
              <div className="modal-backdrop">
                <div className="modal-content animate-modal" data-form-modal tabIndex={-1} role="dialog" aria-modal="true" aria-label="Customer profile">
                  <div className="modal-header">
                    <h3>Edit Member Record</h3>
                    <button type="button" className="btn-close" aria-label="Close customer profile" disabled={modalBusy} onClick={() => setShowEditClientModal(false)}></button>
                  </div>
                  <div className="modal-body"><FormFeedback problem={formProblem}/>
                    <div className="form-group-row">
                      <div className="form-group"><label htmlFor="ui-app-field-4">First name *</label><input id="ui-app-field-4" aria-invalid={!!formProblem.fields.first_name} aria-describedby={formProblem.fields.first_name?"form-error-first_name":undefined} type="text" value={editClientForm.first_name} onChange={(e) => setEditClientForm((prev) => ({ ...prev, first_name: e.target.value }))} /></div>
                      <div className="form-group"><label htmlFor="ui-app-field-5">Surname *</label><input id="ui-app-field-5" aria-invalid={!!formProblem.fields.surname} aria-describedby={formProblem.fields.surname?"form-error-surname":undefined} type="text" value={editClientForm.surname} onChange={(e) => setEditClientForm((prev) => ({ ...prev, surname: e.target.value }))} /></div>
                    </div>
                    <div className="form-group-row">
                      <div className="form-group"><label htmlFor="ui-app-field-6">National ID number</label><input id="ui-app-field-6" aria-invalid={!!formProblem.fields.national_id} aria-describedby={formProblem.fields.national_id?"form-error-national_id":undefined} type="text" value={editClientForm.national_id} onChange={(e) => setEditClientForm((prev) => ({ ...prev, national_id: e.target.value }))} /></div>
                      <div className="form-group"><label htmlFor="ui-app-field-7">Contact number</label><input id="ui-app-field-7" aria-invalid={!!formProblem.fields.contact_number} aria-describedby={formProblem.fields.contact_number?"form-error-contact_number":undefined} type="text" value={editClientForm.contact_number} onChange={(e) => setEditClientForm((prev) => ({ ...prev, contact_number: e.target.value }))} /></div>
                    </div>
                    <div className="form-group-row">
                      <div className="form-group"><label htmlFor="ui-app-field-8">Next-of-kin name</label><input id="ui-app-field-8" aria-invalid={!!formProblem.fields.nok_name} aria-describedby={formProblem.fields.nok_name?"form-error-nok_name":undefined} type="text" value={editClientForm.nok_name} onChange={(e) => setEditClientForm((prev) => ({ ...prev, nok_name: e.target.value }))} /></div>
                      <div className="form-group"><label htmlFor="ui-app-field-9">Next-of-kin contact</label><input id="ui-app-field-9" aria-invalid={!!formProblem.fields.nok_contact} aria-describedby={formProblem.fields.nok_contact?"form-error-nok_contact":undefined} type="text" value={editClientForm.nok_contact} onChange={(e) => setEditClientForm((prev) => ({ ...prev, nok_contact: e.target.value }))} /></div>
                    </div>
                    <div className="form-group">
                      <label htmlFor="ui-app-field-10">Email Address</label>
                      <input id="ui-app-field-10" aria-invalid={!!formProblem.fields.email} aria-describedby={formProblem.fields.email?"form-error-email":undefined} 
                        type="email" 
                        value={editClientForm.email}
                        onChange={(e) => setEditClientForm((prev) => ({ ...prev, email: e.target.value }))}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="ui-app-field-11">Phone Number</label>
                      <input id="ui-app-field-11" aria-invalid={!!formProblem.fields.contact_number} aria-describedby={formProblem.fields.contact_number?"form-error-contact_number":undefined}
                        type="text"
                        value={editClientForm.contact_number}
                        onChange={(e) => setEditClientForm((prev) => ({ ...prev, contact_number: e.target.value }))}
                      />
                    </div>
                  </div>
                  {customerTypesEnabled && <div className="form-group"><label htmlFor="edit-client-address">Physical address</label><input id="edit-client-address" aria-invalid={!!formProblem.fields.physical_address} aria-describedby={formProblem.fields.physical_address?"form-error-physical_address":undefined} maxLength={300} value={editClientForm.physical_address || ""} onChange={e=>setEditClientForm(p=>({...p,physical_address:e.target.value}))}/></div>}
                  <div className="modal-footer">
                    <button type="button" className="btn btn-secondary" disabled={modalBusy} onClick={() => setShowEditClientModal(false)}>Cancel</button>
                    <button type="button" className="btn btn-primary" disabled={modalBusy} aria-busy={modalBusy} onClick={() => handleUpdateClient(editTarget.current)}>Update Profile</button>
                  </div>
                </div>
              </div>
            )}

          </div>
        )}

         {/* VIEW: PAYMENTS & RECEIPTS */}
         {/* VIEW: ADMINISTRATION (Managers Only) */}
        {activeTab === "admin" && user?.role === "manager" && (
          <div className="view-content">
            {/* SUB NAV PILLS */}
            <div className="admin-subnav">
              <button
                type="button"
                className={`subnav-item ${adminSubTab === "summary" ? "active" : ""}`}
                onClick={() => setAdminSubTab("summary")}
              >
                 Summary
              </button>
              <button
                type="button"
                className={`subnav-item ${adminSubTab === "users" ? "active" : ""}`}
                onClick={() => setAdminSubTab("users")}
              >
                 Staff Users
              </button>
              <button
                type="button"
                className={`subnav-item ${adminSubTab === "rooms" ? "active" : ""}`}
                onClick={() => setAdminSubTab("rooms")}
              >
                 Rooms & Pricing
              </button>
              <button
                type="button"
                className={`subnav-item ${adminSubTab === "settings" ? "active" : ""}`}
                onClick={() => setAdminSubTab("settings")}
              >
                 Configurations
              </button>
              <button
                type="button"
                className={`subnav-item ${adminSubTab === "backups" ? "active" : ""}`}
                onClick={() => setAdminSubTab("backups")}
              >
                 Backups
              </button>
              <button
                type="button"
                className={`subnav-item ${adminSubTab === "auditLogs" ? "active" : ""}`}
                onClick={() => setAdminSubTab("auditLogs")}
              >
                 Audit Logs
              </button>
              <button
                type="button"
                className={`subnav-item ${adminSubTab === "reports" ? "active" : ""}`}
                onClick={() => setAdminSubTab("reports")}
              >
                 Financial Reports
              </button>
              <button type="button" className={`subnav-item ${adminSubTab === "pastel" ? "active" : ""}`} onClick={()=>setAdminSubTab("pastel")}>Pastel Export</button>
            </div>
            {adminSubTab === "pastel" && <PastelExport request={apiRequest}/> }
            {["summary","settings"].includes(adminSubTab) && <div className="operations-card">
             {adminSubTab === "settings" && (
               <div className="operations-card">
                 <h3>Payment Policy</h3>
                 <div className="form-group">
                   <label htmlFor="ui-app-field-12">Mode</label>
                   <select id="ui-app-field-12" value={policyForm.mode} onChange={(e) => setPolicyForm((p) => ({ ...p, mode: e.target.value }))}>
                     <option value="full">Full payment</option>
                     <option value="deposit">Deposit</option>
                   </select>
                 </div>
                 <div className="form-group-row">
                   <div className="form-group">
                     <label htmlFor="ui-app-field-13">Deposit %</label>
                     <input id="ui-app-field-13" type="number" min="1" max="100" value={policyForm.deposit_percent} onChange={(e) => setPolicyForm((p) => ({ ...p, deposit_percent: e.target.value }))} />
                   </div>
                   <div className="form-group">
                     <label htmlFor="ui-app-field-14">Deposit fixed</label>
                     <input id="ui-app-field-14" type="number" min="0" value={policyForm.deposit_fixed} onChange={(e) => setPolicyForm((p) => ({ ...p, deposit_fixed: e.target.value }))} />
                   </div>
                 </div>
                 <div className="form-group">
                   <label htmlFor="ui-app-field-15">Accepted methods (comma separated)</label>
                   <input id="ui-app-field-15" value={policyForm.accepted_methods} onChange={(e) => setPolicyForm((p) => ({ ...p, accepted_methods: e.target.value }))} />
                 </div>
                 <button type="button" className="btn btn-primary btn-block" onClick={savePolicy}>Save Policy</button>
               </div>
             )}

              {adminSubTab === "summary" && <><h3>Administration summary</h3>
              <p className="since-text">Bookings, occupancy, income, balances, receipts, staff, logins. Backend-enforced.</p>
              <label htmlFor="summary-staff-filter">Transaction by (payment recorder)</label>
              <select id="summary-staff-filter" value={summaryStaffFilter} onChange={e=>{asyncState.invalidate('summary');setSummaryStaffFilter(e.target.value);setAdminSummary(null);}}><option value="">All staff</option>{summaryStaffOptions.map(staff=><option key={staff.id} value={staff.id}>{staff.name} ({staff.role})</option>)}</select>
              <button type="button" className="btn btn-secondary" onClick={()=>loadAdminSummary()}>Load Summary</button>
              <p className="since-text">Income and transactions use the selected payment recorder. Outstanding balances always cover all active bookings.</p>
              {adminSummary && (
                <div>
                  <div className="stats-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, margin: "12px 0" }}>
                    <div className="stat-card"><div className="stat-value">{adminSummary.occupancy.find((o) => o.status === "occupied")?.c || 0}</div><div className="stat-label">Occupied Rooms</div></div>
                    <div className="stat-card"><div className="stat-value">{currencySymbol}{Number(adminSummary.incomeVerified || 0).toFixed(2)}</div><div className="stat-label">Verified Income</div></div>
                    <div className="stat-card"><div className="stat-value">{currencySymbol}{Number(adminSummary.outstanding || 0).toFixed(2)}</div><div className="stat-label">Outstanding Balances</div></div>
                    <div className="stat-card"><div className="stat-value">{Number(adminSummary.receiptCount || 0)}</div><div className="stat-label">Receipts Issued</div></div>
                  </div>
                  <p><strong>Occupancy:</strong> {adminSummary.occupancy.map((o) => `${o.status}: ${o.c}`).join(" | ")}</p>
                  <p><strong>Verified income:</strong> {currencySymbol}{Number(adminSummary.incomeVerified).toFixed(2)} | <strong>Outstanding:</strong> {currencySymbol}{Number(adminSummary.outstanding).toFixed(2)} | <strong>Pending:</strong> {adminSummary.pendingCount} ({currencySymbol}{Number(adminSummary.pendingAmount || 0).toFixed(2)}) | <strong>Voids:</strong> {adminSummary.voidCount}</p>
                  <h4>Individual payment transactions ({adminSummary.transactionCount || 0})</h4>
                  <p>Verified: {adminSummary.verifiedCount || 0}; Pending: {adminSummary.pendingCount || 0}; Rejected: {adminSummary.rejectedCount || 0}; Voided/reversed: {adminSummary.voidCount || 0}. Only verified, non-voided payments are recognized income.</p>
                  <div className="btn-group-row"><button type="button" disabled={adminSummary.transactionPagination?.previousOffset==null} onClick={()=>loadAdminSummary(adminSummary.transactionPagination.previousOffset)}>Previous transactions</button><button type="button" disabled={!adminSummary.transactionPagination?.hasMore} onClick={()=>loadAdminSummary(adminSummary.transactionPagination.nextOffset)}>Next transactions</button></div>
                  <div className="table-responsive"><table className="data-table"><thead><tr><th>Payment</th><th>Booking</th><th>Customer</th><th>Amount</th><th>Method</th><th>Status</th><th>Transaction By</th><th>Verified By</th><th>Voided By</th></tr></thead><tbody>{(adminSummary.transactions||[]).map(transaction=><tr key={transaction.paymentId}><td>#{transaction.paymentId}</td><td>{transaction.bookingNumber||'#'+transaction.bookingId}</td><td>{transaction.clientName||'-'}</td><td>{currencySymbol}{Number(transaction.amount).toFixed(2)}</td><td>{transaction.method}</td><td>{transaction.category}</td><td>{transaction.recordedBy||'Unknown staff'}</td><td>{transaction.verifiedBy||'-'}</td><td>{transaction.voidedBy||'-'}</td></tr>)}</tbody><tfoot><tr><th colSpan="9">Filtered totals — Verified: {currencySymbol}{Number(adminSummary.transactionTotals?.verified?.amount||0).toFixed(2)}; Pending: {currencySymbol}{Number(adminSummary.transactionTotals?.pending?.amount||0).toFixed(2)}; Rejected: {currencySymbol}{Number(adminSummary.transactionTotals?.rejected?.amount||0).toFixed(2)}; Voided: {currencySymbol}{Number(adminSummary.transactionTotals?.voided?.amount||0).toFixed(2)}</th></tr></tfoot></table></div>
                  <h4>Latest Receipts ({adminSummary.receiptCount})</h4>
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead><tr><th>Receipt #</th><th>Issued</th><th>Member</th><th>Room</th><th>Amount</th><th>Method</th><th>Status</th><th>Transaction By</th></tr></thead>
                      <tbody>
                        {adminSummary.receipts.map((rc) => (
                          <tr key={rc.id}>
                            <td><code>{rc.receiptNumber}</code></td>
                            <td>{formatDateTime(rc.issuedAt)}</td>
                            <td>{rc.clientName || "-"}</td>
                            <td>{rc.roomNumber || "-"}</td>
                            <td>{currencySymbol}{Number(rc.amount || 0).toFixed(2)}</td>
                            <td>{rc.method}</td>
                            <td>{rc.paymentStatus}{rc.category === "voided" || rc.voidedAt ? " (VOIDED)" : ""}</td>
                            <td>{rc.recordedBy || "Unknown staff"}</td>
                          </tr>
                        ))}
                        {adminSummary.receipts.length === 0 && (
                          <tr><td colSpan="8" className="no-records">No receipts issued yet.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <h4>Staff Accounts ({adminSummary.staff.length})</h4>
                  <ul>{adminSummary.staff.map((s) => (<li key={s.id}>{s.name} — {s.email} — {s.role}</li>))}</ul>
                  <h4>Recent Logins</h4>
                  <ul>{adminSummary.logins.slice(0, 10).map((l) => (<li key={l.id}>{l.email} — {l.success ? "success" : "failed"} — {formatDateTime(l.createdAt)}</li>))}</ul>
                </div>
              )}</>}
            </div>}


            <div className="admin-panel-card">
              {/* SUBTAB: USERS */}
              {adminSubTab === "users" && (
                <div>
                  <div className="panel-header">
                    <h3>Staff Account Management</h3>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        setUserForm({ id: null, name: "", email: "", password: "", role: "matron" });
                        setUserFormMode("create");
                        setStaffErrors({});setStaffError("");
                        setStaffErrors({});setStaffError("");setUserFormOpen(true);
                      }}
                    >
                       Add Staff User
                    </button>
                  </div>

                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th>Full Name</th>
                          <th>Email Address</th>
                          <th>System Role</th>
                          <th>Status / last login (Harare)</th><th>Created Date</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usersList.map((staff) => (
                          <tr key={staff.id}>
                            <td>{staff.id}</td>
                            <td><strong>{staff.name}</strong></td>
                            <td>{staff.email}</td>
                            <td>
                              <span className={`badge ${staff.role === "manager" ? "badge-danger" : "badge-secondary"}`}>
                                {staff.role}
                              </span>
                            </td>
                            <td>{staff.isDisabled ? "Disabled" : "Active"} · {staff.lastLogin ? formatDateTime(staff.lastLogin) : "Never"}</td><td>{formatDateTime(staff.createdAt)}</td>
                            <td>
                              <div className="btn-group-row">
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => {
                                    setUserForm({ id: staff.id, name: staff.name, email: staff.email, password: "", role: staff.role });
                                    setUserFormMode("edit");
                                    setStaffErrors({});setStaffError("");setUserFormOpen(true);
                                  }}
                                >
                                  Edit Info
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => {
                                    setPasswordResetState({ open: true, userId: staff.id, email: staff.email, password: "" });
                                  }}
                                >
                                  Reset PW
                                </button>
                                <button
                                  type="button"
                                  className={`btn-xs ${staff.isDisabled ? "btn btn-success" : "btn btn-warning"}`}
                                  onClick={() => staff.isDisabled ? enableUser(staff.id) : disableUser(staff.id)}
                                  title={staff.isDisabled ? "Enable login" : "Disable login"}
                                >
                                  {staff.isDisabled ? "Enable" : "Disable"}
                                </button>
                                {staff.id !== user?.id && (
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-xs"
                                    onClick={() => deleteUser(staff.id)}
                                  >
                                    Delete
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SUBTAB: ROOM PRICING AND ROOMS SETUP */}
              {adminSubTab === "rooms" && (
                <div className="admin-rooms-layout">
                  {/* ROOM TYPES & PRICING */}
                  <div className="admin-column">
                    <div className="panel-header">
                      <h3>Registered Physical Rooms</h3><label className="search-field" htmlFor="admin-room-search">Search rooms<input id="admin-room-search" placeholder="Room, type or status" value={roomSearch} onChange={e=>setRoomSearch(e.target.value)}/></label>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setRoomForm({ id: null, number: "", bedType: adminRoomTypesList[0]?.name || "", status: "vacant" });
                          setRoomFormMode("create");
                          setRoomFormError("");
                          setRoomFormOpen(true);
                        }}
                      >
                         Register Room
                      </button>
                    </div>
                    <div className="table-responsive">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Room No.</th>
                            <th>Profile Type</th><th>Rate / night</th>
                            <th>Booking and housekeeping status</th>
                            <th>Administration</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleRooms.map((pRoom) => (
                            <tr key={pRoom.id}>
                              <td><strong>Room {pRoom.number}</strong></td>
                              <td>{pRoom.bedType}</td><td>{currencySymbol}{Number(dashboard.roomTypes.find(t=>t.name===pRoom.bedType)?.price||0).toFixed(2)}</td>
                              <td>
                                <span className={`status-pill status-${pRoom.status.replace(" ", "-")}`}>{pRoom.status}</span>
                              </td>
                              <td>{pRoom.maintenance ? "Under maintenance" : "No maintenance restriction"}</td>
                              <td>
                                <div className="btn-group-row">
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-xs"
                                    onClick={() => {
                                      setRoomForm({ id: pRoom.id, number: pRoom.number, bedType: pRoom.bedType, status: pRoom.status, maintenance:pRoom.maintenance, bedCount:pRoom.bedCount, bedPrice:pRoom.bedPrice, locked:Boolean(pRoom.activeBookingCount || pRoom.status === "occupied" || pRoom.status === "check-in expected") });
                                      setRoomFormMode("edit");
                                      setRoomFormError("");
                                      setRoomFormOpen(true);
                                    }}
                                  >
                                    Edit Room
                                  </button>
                                  {!pRoom.isClean && <button type="button" className="btn btn-secondary btn-xs" onClick={()=>markRoomCleaned(pRoom.id)}>Mark cleaned</button>}
                                  {!pRoom.activeBookingCount && pRoom.status !== "occupied" && pRoom.status !== "check-in expected" && (
                                    <button
                                      type="button"
                                      className="btn btn-danger btn-xs"
                                      onClick={() => deleteRoom(pRoom.id)}
                                    >
                                      Remove
                                    </button>
                                  )}
                                  {(pRoom.activeBookingCount > 0 || pRoom.status === "occupied") && <small>Active booking or stay prevents removal.</small>}
                                </div>
                              </td>
                            </tr>
                          ))}
                          {!visibleRooms.length&&<tr><td colSpan="6" className="no-records">No rooms match your search.</td></tr>}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div className="admin-column">
                    <div className="panel-header">
                      <h3>Room Profiles & Prices</h3>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setRoomTypeForm({ id: null, name: "", price: 0 });
                          setRoomTypeFormMode("create");
                          setRoomTypeFormOpen(true);
                        }}
                      >
                         Add Room Type
                      </button>
                    </div>
                    <div className="table-responsive">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Room Profile Type</th>
                            <th>Night Price</th>
                            <th>Active Rooms</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {adminRoomTypesList.map((type) => (
                            <tr key={type.id}>
                              <td><strong>{type.name}</strong></td>
                              <td>{currencySymbol}{type.price}</td>
                              <td><span className="badge badge-secondary">{type.roomCount} room(s)</span></td>
                              <td>
                                <div className="btn-group-row">
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-xs"
                                    onClick={() => {
                                      setRoomTypeForm({ id: type.id, name: type.name, price: type.price });
                                      setRoomTypeFormMode("edit");
                                      setRoomTypeFormOpen(true);
                                    }}
                                  >
                                    Edit Type
                                  </button>
                                  {type.roomCount === 0 && (
                                    <button
                                      type="button"
                                      className="btn btn-danger btn-xs"
                                      onClick={() => deleteRoomType(type.id)}
                                    >
                                      Delete
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* PHYSICAL ROOMS MANAGEMENT */}
                  <RoomKeyManagement apiRequest={apiRequest} />
                </div>
              )}

              {/* SUBTAB: SYSTEM CONFIGURATION */}
              {adminSubTab === "settings" && (
                <div className="admin-settings-container">
                  <h3>Global System Configurations</h3>
                  <div className="form-group">
                    <label htmlFor="sysname-input">Accommodation System Name</label>
                    <input
                      id="sysname-input"
                      value={systemSettingsForm.system_name}
                      onChange={(event) => setSystemSettingsForm((prev) => ({ ...prev, system_name: event.target.value }))}
                    />
                  </div>
                  <div className="form-group-row">
                    <div className="form-group">
                      <label htmlFor="currency-select">Display Currency</label>
                      <select
                        id="currency-select"
                        value={systemSettingsForm.currency}
                        onChange={(event) => setSystemSettingsForm((prev) => ({ ...prev, currency: event.target.value }))}
                      >
                        <option value="USD">USD ($)</option>
                        <option value="EUR">EUR (€)</option>
                        <option value="GBP">GBP (£)</option>
                        <option value="NGN">NGN (₦)</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label htmlFor="taxrate-input">Tax rate (%)</label>
                      <input
                        id="taxrate-input"
                        type="number"
                        step="0.1"
                        min="0"
                        value={systemSettingsForm.tax_rate}
                        onChange={(event) => setSystemSettingsForm((prev) => ({ ...prev, tax_rate: event.target.value }))}
                      />
                    </div>
                  </div>
                  <button type="button" className="btn btn-primary" onClick={submitSettings}>
                    Save Configurations
                  </button>
                </div>
              )}

              {/* SUBTAB: BACKUPS */}
              {adminSubTab === "backups" && (
                <div>
                  <div className="panel-header">
                    <h3>Database Backup History</h3>
                    <button type="button" className="btn btn-primary" disabled={protectedBackupReady !== true || backupBusy} onClick={runBackup}>
                      {backupBusy ? "Creating and verifying backup…" : "Run Database Backup Now"}
                    </button>
                  </div>
                  <p role="status">{protectedBackupReady === null ? "Protected backup storage status has not been verified." : protectedBackupReady ? "Protected backup storage is ready." : "Protected backup storage is unavailable or not configured. Contact the administrator."}</p>
                  <p>Restore requires the approved offline recovery procedure.</p>

                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Backup Snapshot Filename</th>
                          <th>Backup Created Date</th>
                        </tr>
                      </thead>
                      <tbody>
                        {backupsList.map((bk) => (
                          <tr key={bk.id}>
                            <td><code>{bk.filename}</code></td>
                            <td>{formatDateTime(bk.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SUBTAB: AUDIT LOGS */}
              {adminSubTab === "auditLogs" && (
                <div>
                  <div className="panel-header">
                    <h3>Staff activity — Africa/Harare</h3>
                  </div>
                  <form onSubmit={e=>{e.preventDefault();loadActivity();}}>
                    {Object.entries({employee:"Employee ID",from:"From",to:"Through",action:"Action",entityType:"Record type",entityId:"Record ID"}).map(([key,label])=>
                      <label key={key}>{label} <input type={key==="from" || key==="to" ? "date" : "text"} value={auditFilters[key]}
                        onChange={e=>setAuditFilters({...auditFilters,[key]:e.target.value})}/></label>)}
                    <button type="submit" className="btn btn-primary">Apply filters</button>
                    <button type="button" className="btn btn-secondary" onClick={()=>loadActivity(0,true)}>Download activity CSV</button>
                  </form>
                  <button type="button" disabled={!auditOffset} onClick={()=>loadActivity(Math.max(0,auditOffset-100))}>Previous</button>
                  <button type="button" disabled={!auditHasMore} onClick={()=>loadActivity(auditOffset+100)}>Next</button>

                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Timestamp</th>
                          <th>Operator Name</th>
                          <th>System Action</th>
                          <th>Resource type</th>
                          <th>Resource ID</th>
                          <th>Outcome</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditLogsList.map((log) => (
                          <tr key={log.id}>
                            <td>{formatDateTime(log.createdAt)}</td>
                            <td>
                              <strong>{log.actorName || "System"}</strong><br />
                              <span className="text-secondary">{log.actorUserId ? "Staff #"+log.actorUserId : "Unidentified"}</span>
                            </td>
                            <td><span className="badge badge-secondary">{log.action}</span></td>
                            <td><code>{log.entityType}</code></td>
                            <td>{log.entityId ?? "-"}</td>
                            <td><code className="text-small">{log.outcome}</code></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SUBTAB: FINANCIAL REPORTS */}
              {adminSubTab === "reports" && (
                <div>
                  <div className="panel-header">
                    <h3>Financial Reports</h3>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={loadFinancialReport}
                      disabled={!reportFilters.from || !reportFilters.to}
                    >
                      Generate Report
                    </button>
                  </div>
                  <div className="form-group-row" style={{ marginBottom: 16 }}>
                    <div className="form-group">
                      <label htmlFor="ui-app-field-16">From Date</label>
                      <input id="ui-app-field-16" type="date" value={reportFilters.from} onChange={(e) => setReportFilters((p) => ({ ...p, from: e.target.value }))} />
                    </div>
                    <div className="form-group">
                      <label htmlFor="ui-app-field-17">To Date</label>
                      <input id="ui-app-field-17" type="date" value={reportFilters.to} onChange={(e) => setReportFilters((p) => ({ ...p, to: e.target.value }))} />
                    </div>
                    <div className="form-group">
                      <label htmlFor="ui-app-field-18">Group By</label>
                      <select id="ui-app-field-18" value={reportFilters.groupBy} onChange={(e) => setReportFilters((p) => ({ ...p, groupBy: e.target.value }))}>
                        <option value="day">Day</option>
                        <option value="month">Month</option>
                      </select>
                    </div>
                  </div>

                  {financialReport && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                      {/* Summary stats */}
                      <div className="stats-grid" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
                        <div className="stat-card"><div className="stat-value">{currencySymbol}{Number(financialReport.financial?.totalIncome || 0).toFixed(2)}</div><div className="stat-label">Total Income</div></div>
                        <div className="stat-card"><div className="stat-value">{currencySymbol}{Number(financialReport.financial?.totalPayments || 0).toFixed(2)}</div><div className="stat-label">Recorded Amount (verified + pending)</div></div>
                        <div className="stat-card"><div className="stat-value">{currencySymbol}{Number(financialReport.outstandingTotal || 0).toFixed(2)}</div><div className="stat-label">Outstanding Balances</div></div>
                        <div className="stat-card"><div className="stat-value">{Number(financialReport.financial?.pendingPayments || 0)}</div><div className="stat-label">Pending Payments</div></div>
                      </div>

                      {/* Income by period */}
                      <div>
                        <h4>Income by Period ({reportFilters.groupBy === "day" ? "Daily" : "Monthly"})</h4>
                        <div className="table-responsive">
                          <table className="data-table">
                            <thead>
                              <tr><th>Period</th><th>Verified Income ({currencySymbol})</th><th>Pending ({currencySymbol})</th><th>Verified Count</th><th>Pending Count</th></tr>
                            </thead>
                            <tbody>
                              {financialReport.incomeByPeriod?.map((row, i) => (
                                <tr key={i}>
                                  <td>{row.period || row.month || row.day}</td>
                                  <td>{currencySymbol}{Number(row.verified || 0).toFixed(2)}</td>
                                  <td>{currencySymbol}{Number(row.pending || 0).toFixed(2)}</td><td>{row.verifiedCount||0}</td><td>{row.pendingCount||0}</td>
                                </tr>
                              ))}
                              {financialReport.incomeByPeriod?.length === 0 && (
                                <tr><td colSpan="5" className="no-records">No data in period.</td></tr>
                              )}
                            </tbody><tfoot><tr><th>Total</th><th>{currencySymbol}{Number(financialReport.financial?.totalIncome||0).toFixed(2)}</th><th>{currencySymbol}{Number(financialReport.financial?.pendingAmount||0).toFixed(2)}</th><th>{financialReport.financial?.verifiedPayments||0}</th><th>{financialReport.financial?.pendingPayments||0}</th></tr></tfoot>
                          </table>
                        </div>
                      </div>

                      {/* Payments by method */}
                      <div>
                        <h4>Payments by Method</h4>
                        <div className="table-responsive">
                          <table className="data-table">
                            <thead>
                              <tr><th>Method</th><th>Verified Count</th><th>Verified ({currencySymbol})</th><th>Pending ({currencySymbol})</th><th>Pending Count</th></tr>
                            </thead>
                            <tbody>
                              {financialReport.paymentsByMethod?.map((row, i) => (
                                <tr key={i}>
                                  <td>{row.method || "-"}</td>
                                  <td>{Number(row.verifiedCount || 0)}</td>
                                  <td>{currencySymbol}{Number(row.verified || 0).toFixed(2)}</td>
                                  <td>{currencySymbol}{Number(row.pending || 0).toFixed(2)}</td><td>{row.pendingCount||0}</td>
                                </tr>
                              ))}
                              {financialReport.paymentsByMethod?.length === 0 && (
                                <tr><td colSpan="5" className="no-records">No data in period.</td></tr>
                              )}
                            </tbody><tfoot><tr><th>Total</th><th>{financialReport.financial?.verifiedPayments||0}</th><th>{currencySymbol}{Number(financialReport.financial?.totalIncome||0).toFixed(2)}</th><th>{currencySymbol}{Number(financialReport.financial?.pendingAmount||0).toFixed(2)}</th><th>{financialReport.financial?.pendingPayments||0}</th></tr></tfoot>
                          </table>
                        </div>
                      </div>

                      {/* Outstanding balances */}
                      <div>
                        <h4>Outstanding Balances</h4>
                        <p>Showing {financialReport.balanceCount?Number(financialReport.balancePagination?.offset||0)+1:0}–{Number(financialReport.balancePagination?.offset||0)+financialReport.balances.length} of {financialReport.balanceCount} eligible bookings. The total includes every eligible booking, not only this page.</p>
                        <div className="btn-group-row"><button type="button" disabled={balancePageBusy||financialReport.balancePagination?.previousOffset==null} onClick={()=>loadOutstandingPage(financialReport.balancePagination.previousOffset)}>Previous balances</button><button type="button" disabled={balancePageBusy||!financialReport.balancePagination?.hasMore} onClick={()=>loadOutstandingPage(financialReport.balancePagination.nextOffset)}>Next balances</button></div>
                        <div className="table-responsive">
                          <table className="data-table">
                            <thead>
                              <tr><th>Booking #</th><th>Member</th><th>National ID</th><th>Total</th><th>Paid</th><th>Balance</th></tr>
                            </thead>
                            <tbody>
                              {financialReport.balances?.map((b) => (
                                <tr key={b.bookingNumber}>
                                  <td>{b.bookingNumber}</td>
                                  <td>{b.clientName || [b.firstName, b.surname].filter(Boolean).join(" ") || "-"}</td>
                                  <td>{b.nationalId || "-"}</td>
                                  <td>{currencySymbol}{Number(b.total || 0).toFixed(2)}</td>
                                  <td>{currencySymbol}{Number(b.paid || 0).toFixed(2)}</td>
                                  <td>{currencySymbol}{Math.max(0, Number(b.total || 0) - Number(b.paid || 0)).toFixed(2)}</td>
                                </tr>
                              ))}
                              {financialReport.balances?.length === 0 && (
                                <tr><td colSpan="6" className="no-records">All balances settled.</td></tr>
                              )}
                            </tbody><tfoot><tr><th colSpan="3">All eligible bookings</th><th>{currencySymbol}{Number(financialReport.balanceBooked||0).toFixed(2)}</th><th>{currencySymbol}{Number(financialReport.balancePaid||0).toFixed(2)}</th><th>{currencySymbol}{Number(financialReport.outstandingTotal||0).toFixed(2)}</th></tr></tfoot>
                          </table>
                        </div>
                      </div>
                    </div>
                  )}
                  {!financialReport && (
                    <p className="since-text">Set date range and click "Generate Report" to view financial data.</p>
                  )}
                </div>
              )}
            </div>
            </div>
         )}
      </main>

      {/* ==========================================
          MODALS & FORM DIALOGS
      ========================================== */}

      {/* USER FORM MODAL */}
      {user?.role==='manager' && userFormOpen && (
        <div className="modal-overlay">
          <div className="modal-card" data-form-modal tabIndex={-1} role="dialog" aria-modal="true" aria-label="Staff account">
            <div className="modal-header">
              <h3>{userFormMode === "create" ? "Add Staff Account" : "Edit Staff Account"}</h3>
              <button type="button" className="btn-close" disabled={savingStaff} onClick={() => setUserFormOpen(false)}>×</button>
            </div>
            <div className="modal-body">
              {staffError && <p className="alert alert-error" role="alert">{staffError}</p>}
              {Object.entries(staffErrors).map(([field,message])=><p key={field} id={"staff-error-"+field} className="alert alert-error" role="alert">{message}</p>)}
              <div className="form-group">
                <label htmlFor="staffname-input">Full Name</label>
                <input
                  id="staffname-input" aria-invalid={!!staffErrors.name} aria-describedby={staffErrors.name?"staff-error-name":undefined}
                  placeholder="John Doe"
                  value={userForm.name}
                  onChange={(event) => setUserForm((prev) => ({ ...prev, name: event.target.value }))}
                />
              </div>
              <div className="form-group">
                <label htmlFor="staffemail-input">Email Address</label>
                <input
                  id="staffemail-input" aria-invalid={!!staffErrors.email} aria-describedby={staffErrors.email?"staff-error-email":undefined}
                  type="email"
                  placeholder="john@accommo.local"
                  value={userForm.email}
                  disabled={userFormMode === "edit"}
                  onChange={(event) => setUserForm((prev) => ({ ...prev, email: event.target.value }))}
                />
              </div>
              {userFormMode === "create" && (
                <div className="form-group">
                  <label htmlFor="staffpass-input">Password</label><p>At least 12 characters; at most 72 UTF-8 bytes. Do not use the default password.</p>
                  <input
                    id="staffpass-input" aria-invalid={!!staffErrors.password} aria-describedby={staffErrors.password?"staff-error-password":undefined}
                    type="password"
                    placeholder="Min 12 characters"
                    value={userForm.password}
                    onChange={(event) => setUserForm((prev) => ({ ...prev, password: event.target.value }))}
                  />
                </div>
              )}
              <div className="form-group">
                <label htmlFor="staffrole-select">Role Assignment</label>
                <select
                  id="staffrole-select" aria-invalid={!!staffErrors.role} aria-describedby={staffErrors.role?"staff-error-role":undefined}
                  value={userForm.role}
                  onChange={(event) => setUserForm((prev) => ({ ...prev, role: event.target.value }))}
                >
                  <option value="matron">Matron (Operator access)</option>
                  <option value="manager">Manager (Full admin access)</option>
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={savingStaff} onClick={() => setUserFormOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={savingStaff} aria-busy={savingStaff} onClick={submitUserForm}>
                {savingStaff ? "Saving…" : userFormMode === "create" ? "Create Account" : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PASSWORD RESET MODAL */}
      {user?.role==='manager' && passwordResetState.open && (
        <div className="modal-overlay">
          <div className="modal-card" data-form-modal tabIndex={-1} role="dialog" aria-modal="true" aria-label="Reset password">
            <div className="modal-header">
              <h3>Reset Password</h3>
              <button type="button" className="btn-close" disabled={modalBusy} onClick={() => setPasswordResetState((prev) => ({ ...prev, open: false }))}>×</button>
            </div>
            <div className="modal-body"><FormFeedback problem={formProblem}/>
              <p>Resetting password for: <strong>{passwordResetState.email}</strong></p>
              <div className="form-group">
                <label htmlFor="newpass-input">New Password</label>
                <input
                  id="newpass-input" aria-invalid={!!formProblem.fields.password} aria-describedby={formProblem.fields.password?"form-error-password":undefined}
                  type="password"
                  placeholder="Min 12 characters"
                  value={passwordResetState.password}
                  onChange={(event) => setPasswordResetState((prev) => ({ ...prev, password: event.target.value }))}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={modalBusy} onClick={() => setPasswordResetState((prev) => ({ ...prev, open: false }))}>Cancel</button>
              <button type="button" className="btn btn-danger" disabled={modalBusy} aria-busy={modalBusy} onClick={submitPasswordReset}>Set New Password</button>
            </div>
          </div>
        </div>
      )}

      {/* ROOM TYPE FORM MODAL */}
      {user?.role==='manager' && roomTypeFormOpen && (
        <div className="modal-overlay">
          <div className="modal-card" data-form-modal tabIndex={-1} role="dialog" aria-modal="true" aria-label="Room profile">
            <div className="modal-header">
              <h3>{roomTypeFormMode === "create" ? "Create Room Profile" : "Edit Room Profile"}</h3>
              <button type="button" className="btn-close" disabled={modalBusy} onClick={() => setRoomTypeFormOpen(false)}>×</button>
            </div>
            <div className="modal-body"><FormFeedback problem={formProblem}/>
              <div className="form-group">
                <label htmlFor="typename-input">Profile Name</label>
                <input
                  id="typename-input" aria-invalid={!!formProblem.fields.name} aria-describedby={formProblem.fields.name?"form-error-name":undefined}
                  placeholder="E.g. Penthouse Suite"
                  value={roomTypeForm.name}
                  onChange={(event) => setRoomTypeForm((prev) => ({ ...prev, name: event.target.value }))}
                />
              </div>
              <div className="form-group">
                <label htmlFor="typeprice-input">Nightly Cost Price ({currencySymbol})</label>
                <input
                  id="typeprice-input" aria-invalid={!!formProblem.fields.price} aria-describedby={formProblem.fields.price?"form-error-price":undefined}
                  type="number"
                  placeholder="0.00"
                  value={roomTypeForm.price}
                  onChange={(event) => setRoomTypeForm((prev) => ({ ...prev, price: event.target.value }))}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={modalBusy} onClick={() => setRoomTypeFormOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={modalBusy} aria-busy={modalBusy} onClick={submitRoomTypeForm}>
                {roomTypeFormMode === "create" ? "Add Type" : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PHYSICAL ROOM FORM MODAL */}
      {user?.role==='manager' && roomFormOpen && (
        <div className="modal-overlay">
          <div className="modal-card" data-form-modal tabIndex={-1} role="dialog" aria-modal="true" aria-label="Room details">
            <div className="modal-header">
              <h3>{roomFormMode === "create" ? "Register Physical Room" : "Edit Room Details"}</h3>
              <button type="button" className="btn-close" disabled={modalBusy} onClick={() => setRoomFormOpen(false)}>×</button>
            </div>
            <div className="modal-body"><FormFeedback problem={formProblem}/>
              {roomFormError && <p role="alert">{roomFormError}</p>}
              <div className="form-group">
                <label htmlFor="roomnumber-input">Room Number</label>
                <input
                  id="roomnumber-input" aria-invalid={!!formProblem.fields.number} aria-describedby={formProblem.fields.number?"form-error-number":undefined}
                  placeholder="E.g. 105"
                  value={roomForm.number}
                  disabled={roomForm.locked}
                  onChange={(event) => setRoomForm((prev) => ({ ...prev, number: event.target.value }))}
                />
              </div>
              <div className="form-group">
                <label htmlFor="roomtype-select">Room Profile Type</label>
                <select
                  id="roomtype-select" aria-invalid={!!formProblem.fields.bedType} aria-describedby={formProblem.fields.bedType?"form-error-bedType":undefined}
                  value={roomForm.bedType}
                  disabled={roomForm.locked}
                  onChange={(event) => setRoomForm((prev) => ({ ...prev, bedType: event.target.value }))}
                >
                  {adminRoomTypesList.map((type) => (
                    <option key={type.id} value={type.name}>
                      {type.name} ({currencySymbol}{type.price}/night)
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                {isDormitory(roomForm.bedType) && <>
                  <label htmlFor="dormitory-bed-count">Number of beds</label>
                  <input id="dormitory-bed-count" type="number" min="1" max="100" required
                    value={roomForm.bedCount ?? ""} disabled={roomForm.locked && roomForm.bedCount != null}
                    onChange={event => setRoomForm(prev => ({...prev,bedCount:event.target.value}))}/>
                  <label htmlFor="dormitory-bed-price">Nightly price per bed</label>
                  <input id="dormitory-bed-price" type="number" min="0" max="1000000" step="0.01" required
                    value={roomForm.bedPrice ?? ""} onChange={event => setRoomForm(prev => ({...prev,bedPrice:event.target.value}))}/>
                </>}
                <p>Current status: <strong>{roomForm.status}</strong>. Booking and housekeeping actions set this status.</p>
                <label htmlFor="room-maintenance"><input id="room-maintenance" type="checkbox" checked={!!roomForm.maintenance}
                  disabled={roomForm.locked && !roomForm.maintenance}
                  onChange={event => setRoomForm(prev => ({...prev,maintenance:event.target.checked}))} /> Under maintenance</label>
                {roomForm.locked && <p>An active booking or stay prevents room number, profile and new maintenance changes.</p>}
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={modalBusy} onClick={() => setRoomFormOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={modalBusy} aria-busy={modalBusy} onClick={submitRoomForm}>
                {roomFormMode === "create" ? "Register Room" : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {receiptPrintView && <p className="receipt-print-warning">Use the application Print action to validate current payment status before printing.</p>}
      {/* RECEIPT PRINT VIEW */}
      {receiptPrintView && (
        <div className="receipt-print-overlay" ref={receiptOverlay} data-form-modal tabIndex={-1} role="dialog" aria-modal="true" aria-label="Receipt preview" data-paper-format={receiptPaper}>
          <style media="print">{receiptPageRule(receiptPaper)}</style>
          <div className="receipt-print-content">
            <div className="receipt-paper">
              <div className="receipt-header">
                <div className="receipt-brand">
                  <h2>YWCA {receiptPrintView.system || "Accommodation"}</h2>
                  <p>Accommodation Management System</p>
                </div>
                <div className="receipt-meta">
                  {receiptPrintView.kind === "acknowledgment" ? <><h3>Payment acknowledgment</h3><p className="pending-print"><strong>{receiptPrintView.receipt.paymentStatus === "pending" ? "PENDING VERIFICATION" : receiptPrintView.receipt.paymentStatus.toUpperCase()}</strong></p><p>Not an official receipt · Payment #{receiptPrintView.receipt.paymentId}</p></> : <p><strong>Official Receipt No:</strong> {receiptPrintView.receipt.receiptNumber}</p>}
                  <p><strong>Date:</strong> {formatDateTime(receiptPrintView.receipt.issuedAt || receiptPrintView.receipt.paidAt)}</p>
                </div>
              </div>

              <div className="receipt-body">
                <div className="receipt-section">
                  <h3>Member Details</h3>
                  <p><strong>Name:</strong> {receiptPrintView.receipt.firstName ? `${receiptPrintView.receipt.firstName} ${receiptPrintView.receipt.surname || ""}`.trim() : receiptPrintView.receipt.clientName}</p>
                  <p><strong>National ID:</strong> {receiptPrintView.receipt.nationalId || "Not provided"}</p>
                  <p><strong>Contact:</strong> {receiptPrintView.receipt.contactNumber || "Not provided"}</p>
                  <p><strong>Next-of-Kin:</strong> {receiptPrintView.receipt.nokName || "Not provided"}</p>
                  <p><strong>NOK Contact:</strong> {receiptPrintView.receipt.nokContact || "Not provided"}</p>
                </div>

                <div className="receipt-section">
                  <h3>Stay Details</h3>
                  <p><strong>Booking Number:</strong> {receiptPrintView.receipt.bookingNumber}</p>
                  <p><strong>Room:</strong> {receiptPrintView.receipt.roomNumber}</p>
                  <p><strong>Billable Nights:</strong> {receiptPrintView.receipt.nights}</p>
                  <p><strong>Planned Check-out:</strong> {formatDateTime(receiptPrintView.receipt.checkOutExpectedAt)}</p>
                  <p><strong>Check-in Date:</strong> {formatDateTime(receiptPrintView.receipt.checkInExpectedAt)}</p>
                </div>

                <div className="receipt-section">
                  <h3>Payment Details</h3>
                  <p><strong>Amount Received:</strong> {currencySymbol}{Number(receiptPrintView.receipt.amount).toFixed(2)}</p>
                  <p><strong>Total Booking Charge:</strong> {currencySymbol}{Number(receiptPrintView.receipt.total || 0).toFixed(2)}</p>
                  {receiptPrintView.kind !== "acknowledgment" && <p><strong>Balance after verified payments:</strong> {currencySymbol}{Number(Number(receiptPrintView.receipt.total || 0) - Number(receiptPrintView.receipt.verifiedPaid || 0)).toFixed(2)}</p>}
                  <p><strong>Payment Method:</strong> {receiptPrintView.receipt.method}</p>
                  <p><strong>Transaction Reference:</strong> {receiptPrintView.receipt.reference || "None"}</p>
                  <p><strong>Payment Status:</strong> {receiptPrintView.receipt.paymentStatus}</p>
                  {receiptPrintView.receipt.voidedAt && (
                    <p className="receipt-voided"><strong>VOIDED</strong> on {new Date(receiptPrintView.receipt.voidedAt).toLocaleString("en-GB", {timeZone:"Africa/Harare"})}</p>
                  )}
                </div>

                <div className="receipt-section">
                  <h3>Processed By</h3>
                  <p><strong>Cashier:</strong> {receiptPrintView.receipt.cashier || "N/A"}</p>
                </div>
              </div>

              <div className="receipt-footer">
                <p>Thank you for choosing YWCA Accommodation.</p>
                <p className="receipt-small">Printed on {now.toLocaleString("en-GB", {timeZone:"Africa/Harare"})}. {receiptPrintView.kind === "acknowledgment" ? "Acknowledgment only; payment status is shown above." : "Reprinting does not issue a new receipt."}</p>
              </div>
            </div>

            <div className="receipt-print-actions">
              <button type="button" className="btn btn-secondary" onClick={closePrintView}>Close</button>
              <label htmlFor="receipt-thermal-paper">Thermal paper
                <select id="receipt-thermal-paper" disabled={printingReceipt} value={thermalPaper} onChange={event=>{const value=event.target.value;setThermalPaper(value);setReceiptPaper(value);rememberThermalPaper(undefined,value);}}>
                  <option value="thermal-58">58 mm</option><option value="thermal-80">80 mm</option>
                </select>
              </label>
              <button type="button" className="btn btn-primary" disabled={printingReceipt} onClick={()=>printCurrentReceipt(thermalPaper)}>Print Thermal</button>
              <button type="button" className="btn btn-primary" disabled={printingReceipt} onClick={()=>printCurrentReceipt('a4')}>Print A4</button>
              <p className="receipt-printer-help">Select the matching paper size in your Windows printer driver. For thermal paper use 100% scale and turn off browser headers and footers. Printing uses this workstation's printer.</p>
            </div>
          </div>
        </div>
      )}
      {scanTarget && <RoomKeyScanDialog key={`${scanTarget.bookingId}-${scanTarget.direction}`} target={scanTarget}
        loadCheckoutRequirements={bookingId => apiRequest(`/bookings/${bookingId}/checkout-requirements`)}
        onClose={() => setScanTarget(null)} onScan={async barcode => {
          if (scanTarget.direction === "in") {
            await requireRoomKeyScanning(apiRequest);
            await markCheckedIn(scanTarget.bookingId, barcode);
          } else {
            await requireRoomKeyCheckout(apiRequest, scanTarget.bookingId);
            await markCheckedOut(scanTarget.bookingId, barcode);
          }
          setScanTarget(current=>current?.bookingId===scanTarget.bookingId&&current?.direction===scanTarget.direction?null:current);
        }} />}
    </div>
  );
}
