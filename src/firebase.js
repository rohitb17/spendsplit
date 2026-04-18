import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from "firebase/auth";
import { getFirestore, collection, doc, setDoc, deleteDoc, getDocs, writeBatch, query, where } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyC_2XDvwy8nXH8uoZEOfAMQgdYK-ZaGrzE",
  authDomain: "spendsplit-7ded2.firebaseapp.com",
  projectId: "spendsplit-7ded2",
  storageBucket: "spendsplit-7ded2.firebasestorage.app",
  messagingSenderId: "629429419167",
  appId: "1:629429419167:web:9b2f6a7d81cf5b1d14f6aa"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
const provider = new GoogleAuthProvider();

// ─── AUTH ────────────────────────────────────────────────────
export function loginWithGoogle() {
  return signInWithPopup(auth, provider);
}

export function logout() {
  return signOut(auth);
}

export function onAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

// ─── FIRESTORE CRUD ─────────────────────────────────────────
function txnCol(uid) {
  return collection(db, "users", uid, "transactions");
}

export async function fsGetAll(uid) {
  const snap = await getDocs(txnCol(uid));
  return snap.docs.map(d => d.data());
}

export async function fsPutMany(uid, items) {
  const batch = writeBatch(db);
  for (const item of items) {
    batch.set(doc(db, "users", uid, "transactions", item.id), item);
  }
  return batch.commit();
}

export async function fsPut(uid, item) {
  return setDoc(doc(db, "users", uid, "transactions", item.id), item);
}

export async function fsDelete(uid, id) {
  return deleteDoc(doc(db, "users", uid, "transactions", id));
}

export async function fsClear(uid) {
  const snap = await getDocs(txnCol(uid));
  const batch = writeBatch(db);
  snap.docs.forEach(d => batch.delete(d.ref));
  return batch.commit();
}
