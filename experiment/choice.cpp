// Four-way constrained decoding using the model's native chat template.
#include "llama.h"
#include <iostream>
#include <vector>
#include <chrono>
#include <stdexcept>
#include <string>
#include <algorithm>
int main(int argc, char **argv) {
    if (argc!=2) return 1;
    llama_backend_init();
    auto params=llama_model_default_params();
    params.n_gpu_layers=0;
    auto model=llama_model_load_from_file(argv[1],params);
    if (!model) return 2;
    auto config=llama_context_default_params();
    config.n_threads=config.n_threads_batch=5;
    config.n_ctx=config.n_batch=1024;
    auto ctx=llama_init_from_model(model,config);
    if (!ctx) return 3;
    auto vocab=llama_model_get_vocab(model);
    auto tmpl=llama_model_chat_template(model,nullptr);
    if (!tmpl) throw std::runtime_error("Missing chat template");
    std::vector<llama_token> labels(4);
    for(int i=0;i<4;++i){
        char ch='A'+i;
        if(llama_tokenize(vocab,&ch,1,&labels[i],1,false,false)!=1)
            throw std::runtime_error("Expected single-token choices");
    }
    std::string line;
    while(std::getline(std::cin,line)){
        auto start=std::chrono::steady_clock::now();
        llama_memory_clear(llama_get_memory(ctx),true);
        llama_chat_message msg={"user",line.c_str()};
        char prompt[16384];
        int len=llama_chat_apply_template(tmpl,&msg,1,true,prompt,sizeof prompt);
        if(len<0||len>=(int)sizeof prompt) return 4;
        std::vector<llama_token> ids(1024);
        int n=llama_tokenize(vocab,prompt,len,ids.data(),ids.size(),true,true);
        if(n<=0||llama_decode(ctx,llama_batch_get_one(ids.data(),n)))return 5;
        auto logits=llama_get_logits_ith(ctx,-1);
        std::cout<<n<<" "<<std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count();
        for(auto label:labels) std::cout<<" "<<logits[label];
        std::cout<<std::endl;
    }
    llama_free(ctx);
    llama_model_free(model);
    llama_backend_free();
}
